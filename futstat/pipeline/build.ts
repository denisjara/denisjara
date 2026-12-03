/**
 * CLI: data-store/<compId>.json → public/data/*.json (contrato en src/types/data.ts).
 *
 *   npx tsx pipeline/build.ts [--only=laliga,champions] [--fast] [--now=2026-11-03T12:00:00Z] [--out=dir] [--no-sanity] [--allow-stale] [--variant=nombre]
 *                             [--ledger-dir=dir] [--no-ledger]
 *
 *   --only       publica solo esas competiciones (los modelos se ajustan siempre con todos los stores)
 *   --fast       menos iteraciones (simulación 2.000, re-ajuste walk-forward quincenal) para depurar
 *   --now        fecha de referencia (por defecto, ahora)
 *   --out        directorio de salida (por defecto public/data)
 *   --no-sanity  valida solo el contrato, sin umbrales de cordura (desarrollo con datos parciales)
 *   --allow-stale publica aunque la última descarga correcta de ESPN tenga más de 72 h (desarrollo con un almacén viejo)
 *   --variant    (banco de pruebas) publica con la variante pipeline/experiments/<nombre>.ts en lugar de producción;
 *                pensado para revisar los JSON de una variante con --out (no lo uses para public/data)
 *   --ledger-dir registro en vivo (por defecto data-store/ledger). Solo se ESCRIBE en un build de producción completo
 *                (sin --only, --fast ni --variant) hacia la salida por defecto, o si se indica --ledger-dir
 *   --no-ledger  no escribe el registro en vivo (lo lee igualmente para learning.json)
 *
 *   Reloj: con un --now a más de 15 min del reloj del sistema (pasado o futuro) el registro en vivo solo se LEE, salvo
 *   con un --ledger-dir distinto de data-store/ledger (un registro aparte para pruebas). Así un build de depuración con
 *   una fecha futura no congela predicciones antes de tiempo ni deja en builds.json marcas que bloqueen los builds reales,
 *   y uno con una fecha pasada no reescribe el historial. Las marcas futuras que ya hubiera en builds.json se ignoran.
 *
 * Seguridad del equipo: --out solo acepta un directorio inexistente, vacío o con una salida anterior de FutStat (nunca
 * borra contenido ajeno) y un cerrojo impide dos builds a la vez sobre la misma salida.
 *
 * Fases: índices + modelos actuales (Elo global, Dixon-Coles por liga, Elo→goles, medias de goles) →
 * Dixon-Coles walk-forward y predicciones pre-partido de la temporada actual (xG proxy, backtest, aciertos) →
 * pronósticos de alta confianza (historial walk-forward, calibración → holdout, reglas de producción) →
 * pronósticos del día (familias de tiros, faltas y jugadores, récord de la regla diaria) →
 * cuota alta 6+ (selecciones walk-forward recogidas en la misma pasada, récord de la regla diaria por tipo) →
 * combinada 6 (la regla del día replicada sobre los tramos walk-forward de alta confianza y del apartado diario) →
 * competiciones (clasificación con forma/xPts/Elo, próximos, resultados, estadísticas, ratings, simulación,
 * jugadores, backtest, insights) → fichas de partido → jugadores → fichas de equipo → valor, alta confianza,
 * pronósticos del día, cuota alta 6+, combinada 6, aprendizaje (registro en vivo: pipeline/learning/ledger.ts), portada,
 * modelo, meta.
 *
 * PUERTA DE CALIDAD: todo se escribe en un directorio temporal (`<salida>.tmp`, p. ej. public/data.tmp), se valida
 * con scripts/validate-data.ts (contrato + umbrales de cordura) y SOLO si pasa sustituye a la salida: la versión
 * anterior se aparta a `<salida>.prev`, el temporal se renombra a la salida y la anterior se borra al final (si el
 * renombrado falla se restaura). Si la validación falla, el proceso sale con código 1 y la salida anterior queda
 * intacta. Un build interrumpido se recupera al empezar el siguiente. El registro en vivo de predicciones
 * (data-store/ledger) se escribe SOLO después de publicar: lo rechazado nunca entra en el historial.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { BacktestSummary, CompetitionMeta, MetaFile } from '../src/types/data';
import { COMPETITIONS, OUTPUT_DIR, ROOT_DIR } from './config';
import { loadAllStores } from './store';
import { applyParamsFile, LEARNING_DIR } from './learning/params';
import { activeOverrides } from './learning/overrides';
import { readState } from './learning/autotune';
import { LEDGER_CLOCK_TOLERANCE_MS, LEDGER_DIR, LedgerSession, ledgerSummaryLine, type LedgerSummary, type PersistReport } from './learning/ledger';
import { backtestItems, buildLearningFile, homeLearning, type TuningState } from './learning/publish';
import { computeWalkForward, createContext, type BuildOptions } from './publish/context';
import { buildCompetition } from './publish/competition';
import { buildMatchFile } from './publish/matches';
import { buildTeamFile, primaryCompetition, teamCompetitions, teamsToPublish } from './publish/teams';
import { buildConfidenceFile, homeConfidence, prepareConfidence } from './publish/confidence';
import { buildDailyFile, dailyFamiliesSummary, dailySummaryLine, homeDaily, prepareDaily } from './publish/daily';
import { buildLongshotFile, homeLongshot, longshotCollector, longshotSummaryLine, prepareLongshots } from './publish/longshots';
import { buildCombo6File, combo6SummaryLine, homeCombo6, prepareCombo6 } from './publish/combo6';
import type { LongshotHistoryItem } from './analytics/longshots';
import type { ConfidenceHistoryItem } from './analytics/confidence';
import { dailyHistory, type DailyHistory } from './analytics/daily';
import {
  aggregateBacktest,
  buildHomeFile,
  buildMetaFile,
  buildModelFile,
  buildPlayersFile,
  buildValueFile,
  collectValueBets,
  globalPlayerRows,
} from './publish/root';
import {
  JsonWriter,
  LockedError,
  PhaseTimer,
  UnsafeOutputError,
  acquireLock,
  assertSafeOutputDir,
  formatBytes,
  recoverInterruptedSwap,
  stagingDirFor,
  swapDir,
  type CleanStats,
} from './publish/util';
import { DEFAULT_SANITY, validateDataDir, type ValidateOptions, type ValidationResult } from '../scripts/validate-data';
import { loadVariant } from './experiments/load';
import type { ModelVariant } from './experiments/types';

export interface RunBuildOptions extends BuildOptions {
  outDir: string;
  /** historial walk-forward de alta confianza ya calculado (tests); por defecto lo calcula el motor */
  confidenceHistory?: ConfidenceHistoryItem[];
  /**
   * (tests, junto con confidenceHistory) historial de las familias adicionales del apartado diario: mismos partidos y
   * orden que confidenceHistory. Sin él, con confidenceHistory el apartado diario solo usa las familias existentes.
   */
  dailyExtraHistory?: ConfidenceHistoryItem[];
  /**
   * (tests, junto con confidenceHistory) historial walk-forward de «Cuota alta 6+». Sin él, con confidenceHistory el
   * apartado se publica sin historial (y sin recomendaciones).
   */
  longshotHistory?: LongshotHistoryItem[];
  /** validación antes de publicar (por defecto contrato + umbrales de cordura de producción) */
  validate?: ValidateOptions;
  /**
   * Aprendizaje (learning.json): registro en vivo y estado del autoajuste. Sin esto (tests) el registro está vacío y en
   * memoria y no hay rondas de autoajuste.
   */
  learning?: {
    /** directorio del registro en vivo (data-store/ledger) */
    ledgerDir?: string;
    /** escribir el registro tras publicar (si no, solo se lee) */
    writeLedger?: boolean;
    /** directorio del estado del autoajuste (data-store/learning) */
    stateDir?: string;
    /**
     * escribir el registro aunque `now` esté lejos del reloj del sistema (solo un registro aparte o tests); por defecto
     * no: ese build solo lee el registro
     */
    allowClockSkew?: boolean;
    /** reloj del sistema (ms) al empezar el build; por defecto Date.now() al entrar en runBuild (los tests lo fijan) */
    wallNow?: number;
  };
}

/** La salida generada no pasó la validación: no se ha publicado nada (la salida anterior sigue intacta). */
export class PublishRejectedError extends Error {
  readonly validation: ValidationResult;
  constructor(validation: ValidationResult) {
    super(`Datos rechazados por la validación (${validation.errors.length} errores): no se publica nada y se conserva la versión anterior`);
    this.name = 'PublishRejectedError';
    this.validation = validation;
  }
}

export { stagingDirFor };

export interface BuildReport {
  outDir: string;
  seconds: number;
  phases: { name: string; seconds: number }[];
  files: number;
  bytes: number;
  bytesByDir: Record<string, { files: number; bytes: number }>;
  competitions: number;
  matchFiles: number;
  teamFiles: number;
  valueBets: number;
  /** valores corregidos al sanear el JSON (deberían ser 0) */
  cleaned: CleanStats;
  /** registro en vivo: actividad de este build y lo escrito tras publicar */
  ledger: LedgerSummary & { persisted?: PersistReport; persistError?: string };
}

function packageVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8')) as { version?: string };
    return pkg.version ?? '1.0.0';
  } catch {
    return '1.0.0';
  }
}

/** Ejecuta el build completo y escribe la salida en opts.outDir (sustituyéndola). */
export function runBuild(opts: RunBuildOptions): BuildReport {
  const log = opts.log ?? ((msg: string) => console.log(msg));
  // Antes de calcular nada: el destino debe ser una salida de FutStat (nunca se borra contenido ajeno) y nadie más
  // puede estar publicando en él (dos builds a la vez compartirían <salida>.tmp y fallarían los dos).
  const outDir = path.resolve(opts.outDir.replace(/[\\/]+$/, ''));
  assertSafeOutputDir(outDir, ROOT_DIR);
  const releaseLock = acquireLock('build', outDir, `La salida ${outDir}`);
  try {
    return runBuildLocked(opts, outDir, log);
  } finally {
    releaseLock();
  }
}

function runBuildLocked(opts: RunBuildOptions, outDir: string, log: (msg: string) => void): BuildReport {
  // reloj del sistema al EMPEZAR: el ajuste de modelos puede tardar minutos y no debe contar como desfase de --now
  const wallNow = opts.learning?.wallNow ?? Date.now();
  const timer = new PhaseTimer(log);
  const ctx = createContext({ ...opts, log });
  timer.lap(
    'Índices y modelos actuales',
    `${ctx.allMatches.length} partidos, ${ctx.suite.eloBuild.samples.length} terminados, ${ctx.suite.dcModels.size} ligas DC, ${ctx.globalEloRank.size} equipos con Elo`,
  );

  const wf = computeWalkForward(ctx);
  timer.lap('Walk-forward y predicciones pre-partido', `${wf.refits} ajustes DC, ${wf.predictions} partidos`);

  // alta confianza: ANTES de construir cualquier MatchSummary (prediction.safe y MatchFile.confidence lo leen del ctx).
  // El historial walk-forward se calcula UNA vez para las familias existentes (confidence.json) y las adicionales del
  // apartado diario (daily.json): cada partido se predice una sola vez.
  let history: DailyHistory | undefined;
  // «Cuota alta 6+»: sus selecciones walk-forward se recogen en la MISMA pasada (gancho visitExtra; no cambia nada más)
  const longshotCol = longshotCollector(ctx);
  if (!opts.confidenceHistory) {
    try {
      history = dailyHistory(ctx, { log, visitExtra: longshotCol.visit });
    } catch (e) {
      log(`  aviso: historial de las familias del apartado diario no disponible (${(e as Error)?.message ?? e})`);
    }
  }
  const confidence = prepareConfidence(ctx, { history: opts.confidenceHistory ?? history?.base });
  const ho = confidence.ev?.holdout;
  timer.lap(
    'Alta confianza (walk-forward y holdout)',
    confidence.ev
      ? `holdout ${ho!.hits}/${ho!.n} = ${(ho!.n ? (ho!.hitRate * 100).toFixed(1) : '—')} % · ${confidence.ev.rules.rules.length} reglas · ${confidence.upcoming} picks próximos`
      : (confidence.error ?? 'no disponible'),
  );

  // pronósticos del día: familias adicionales (tiros, faltas, jugadores) y récord de la regla de selección diaria
  const daily = prepareDaily(ctx, confidence, history ?? { extra: opts.dailyExtraHistory });
  timer.lap('Pronósticos del día (familias y récord)', dailySummaryLine(daily));

  // cuota alta 6+: historial fuera de muestra de la regla diaria y tipos publicables
  const longshots = prepareLongshots(ctx, history ? longshotCol.items : opts.longshotHistory);
  timer.lap('Cuota alta 6+ (historial)', longshotSummaryLine(longshots));

  // combinada 6: la misma regla del día replicada en los días pasados con los tramos walk-forward ya calculados
  const combo6 = prepareCombo6(ctx, confidence, daily);
  timer.lap('Combinada 6 (historial)', combo6SummaryLine(combo6));

  // registro en vivo: se carga ahora; las fichas publicadas se anotan al escribirlas y se persiste tras publicar
  const ledger = new LedgerSession(
    {
      dir: opts.learning?.ledgerDir ?? '',
      write: !!opts.learning?.ledgerDir && !!opts.learning?.writeLedger,
      log,
      wallNow,
      allowClockSkew: !!opts.learning?.allowClockSkew,
    },
    new Date(ctx.now),
  );
  const tuningState: TuningState = opts.learning?.stateDir ? readState(opts.learning.stateDir) : { params: null, log: [] };

  const staging = stagingDirFor(outDir);
  assertSafeOutputDir(outDir, ROOT_DIR); // otra vez: pudo cambiar mientras se ajustaban los modelos
  recoverInterruptedSwap(outDir);
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  const writer = new JsonWriter(staging);

  try {
    // ---- tolerancia por partido: una ficha que no se puede construir (registro anómalo) se omite y el partido deja de
    // anunciarse con hasDetail=true ANTES de escribir nada que lo referencie; el resto se publica (degradar, no rechazar)
    const brokenMatches: string[] = [];
    for (const id of [...ctx.detailIds]) {
      const m = ctx.matchById.get(id);
      if (!m) continue;
      try {
        buildMatchFile(ctx, m);
      } catch (e) {
        ctx.detailIds.delete(id);
        brokenMatches.push(`${id} (${(e as Error)?.message ?? e})`);
      }
    }
    if (brokenMatches.length) log(`  aviso: ${brokenMatches.length} fichas de partido omitidas por datos anómalos: ${brokenMatches.slice(0, 5).join('; ')}`);

    // ---- competiciones
    const metas: CompetitionMeta[] = [];
    const per: { compId: string; compName: string; backtest: BacktestSummary }[] = [];
    let simFixtures = 0;
    let synthetic = 0;
    for (const comp of ctx.publish) {
      const b = buildCompetition(ctx, comp);
      writer.write(`competitions/${comp.id}.json`, b.file);
      metas.push(b.meta);
      if (b.file.backtest) per.push({ compId: comp.id, compName: comp.name, backtest: b.file.backtest });
      simFixtures += b.stats.simulatedFixtures;
      synthetic += b.stats.syntheticFixtures;
    }
    timer.lap('Competiciones', `${metas.length} archivos, ${simFixtures} partidos simulados (${synthetic} de calendario completado)`);

    // ---- fichas de partido
    let matchFiles = 0;
    for (const id of ctx.detailIds) {
      const m = ctx.matchById.get(id);
      if (!m) continue;
      const file = buildMatchFile(ctx, m);
      writer.write(`matches/${id}.json`, file);
      ledger.observe(file);
      matchFiles++;
    }
    timer.lap('Fichas de partido', `${matchFiles} archivos`);
    ledger.finish(ctx);
    timer.lap('Registro en vivo (congelar y liquidar)', ledgerSummaryLine(ledger.summary()));

    // ---- jugadores
    const players = globalPlayerRows(ctx);
    const playersFile = buildPlayersFile(ctx, players);
    writer.write('players.json', playersFile);
    timer.lap('Jugadores', `${players.length} con minutos, ${playersFile.players.length} publicados`);

    // ---- equipos
    const compsByTeam = teamCompetitions(ctx);
    const teamIds = teamsToPublish(ctx, compsByTeam);
    const teamIndex: MetaFile['teams'] = [];
    let brokenTeams = 0;
    for (const id of teamIds) {
      const comps = compsByTeam.get(id) ?? [];
      let file: ReturnType<typeof buildTeamFile>;
      try {
        file = buildTeamFile(ctx, id, comps, players);
      } catch (e) {
        // ficha de equipo anómala: se omite (y no entra en el índice del buscador); el resto se publica
        if (brokenTeams++ < 5) log(`  aviso: ficha del equipo ${id} omitida: ${(e as Error)?.message ?? e}`);
        continue;
      }
      writer.write(`teams/${id}.json`, file);
      const entry: MetaFile['teams'][number] = { id, name: file.team.name, abbr: file.team.abbr, compId: primaryCompetition(ctx, id, comps) };
      if (file.team.logo) entry.logo = file.team.logo;
      if (file.team.color) entry.color = file.team.color;
      teamIndex.push(entry);
    }
    teamIndex.sort((a, b) => a.name.localeCompare(b.name, 'es'));
    timer.lap('Fichas de equipo', `${teamIds.length} archivos`);

    // ---- raíz
    const bets = collectValueBets(ctx);
    writer.write('value.json', buildValueFile(ctx, bets));
    const backtest = aggregateBacktest(per);
    const confidenceFile = buildConfidenceFile(ctx, confidence);
    writer.write('confidence.json', confidenceFile);
    const dailyFile = buildDailyFile(ctx, daily, confidence);
    writer.write('daily.json', dailyFile);
    const longshotFile = buildLongshotFile(ctx, longshots);
    writer.write('longshots.json', longshotFile);
    const combo6File = buildCombo6File(ctx, combo6);
    writer.write('combo6.json', combo6File);
    const metaFile = buildMetaFile(ctx, metas, teamIndex, { players: players.length, valueBets: bets.length }, packageVersion());
    const learningFile = buildLearningFile({
      now: new Date(ctx.now),
      generatedAt: ctx.refDate,
      records: ledger.records.values(),
      backtest: backtestItems(ctx),
      tuning: tuningState,
      active: activeOverrides(),
      builds: ledger.builds,
      dataUpdatedAt: metaFile.dataUpdatedAt,
    });
    writer.write('learning.json', learningFile);
    writer.write(
      'home.json',
      buildHomeFile(
        ctx,
        bets,
        players,
        backtest,
        homeConfidence(ctx, confidence),
        homeDaily(dailyFile),
        homeLongshot(longshotFile, ctx.now),
        homeCombo6(combo6File, ctx.now),
        homeLearning(learningFile),
      ),
    );
    writer.write(
      'model.json',
      buildModelFile(
        ctx,
        per,
        backtest,
        { competitions: metas.length, teams: teamIds.length, players: players.length, valueBets: bets.length },
        confidenceFile,
        { file: dailyFile, families: dailyFamiliesSummary(daily) },
        longshotFile,
        combo6File,
      ),
    );
    writer.write('meta.json', metaFile);
    timer.lap(
      'Portada, valor, confianza, día, 6+, combinada 6, aprendizaje, modelo y meta',
      `${bets.length} apuestas de valor, ${confidenceFile.picks.length} picks de alta confianza, ${dailyFile.days.reduce((n, d) => n + d.counts.picks, 0)} picks del día en ${dailyFile.days.length} días, ${longshotFile.days.reduce((n, d) => n + d.bets.length, 0)} apuestas de cuota alta, ${combo6File.days.filter((d) => d.main).length} combinadas 6 · ${combo6SummaryLine(combo6, combo6File)}`,
    );

    // ---- puerta de calidad: solo se publica si el conjunto completo pasa la validación
    const validation = validateDataDir(staging, { ...(opts.validate ?? {}), partial: opts.validate?.partial ?? !!opts.only?.length });
    if (!validation.ok) throw new PublishRejectedError(validation);
    timer.lap('Validación (contrato y cordura)', `${validation.files} archivos válidos`);

    swapDir(staging, outDir);

    // registro en vivo: solo lo publicado entra en el historial (un fallo aquí no deshace la publicación)
    const ledgerReport: BuildReport['ledger'] = ledger.summary();
    try {
      const persisted = ledger.persist();
      if (persisted) {
        ledgerReport.persisted = persisted;
        timer.lap('Registro en vivo (escritura)', `${persisted.written.length} meses escritos, ${persisted.removed.length} eliminados${persisted.skipped.length ? `, ${persisted.skipped.length} ilegibles sin tocar` : ''}`);
      }
    } catch (e) {
      ledgerReport.persistError = (e as Error)?.message ?? String(e);
      log(`  AVISO: no se pudo escribir el registro en vivo: ${ledgerReport.persistError}`);
    }

    const report: BuildReport = {
      outDir,
      seconds: timer.total(),
      phases: timer.phases,
      files: writer.files,
      bytes: writer.bytes,
      bytesByDir: Object.fromEntries(writer.bytesByDir),
      competitions: metas.length,
      matchFiles,
      teamFiles: teamIndex.length,
      valueBets: bets.length,
      cleaned: writer.clean,
      ledger: ledgerReport,
    };
    return report;
  } catch (e) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw e;
  }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function argValue(args: string[], name: string): string | undefined {
  const a = args.find((x) => x === `--${name}` || x.startsWith(`--${name}=`));
  if (!a) return undefined;
  const i = a.indexOf('=');
  return i >= 0 ? a.slice(i + 1) : '';
}

export async function main(args: string[]): Promise<number> {
  const only = argValue(args, 'only')
    ?.split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const fast = argValue(args, 'fast') !== undefined;
  const nowArg = argValue(args, 'now');
  const wallNow = Date.now();
  const now = nowArg ? new Date(nowArg) : new Date(wallNow);
  if (Number.isNaN(now.getTime())) throw new Error(`--now inválido: ${nowArg}`);
  const outDir = path.resolve(argValue(args, 'out') || OUTPUT_DIR);
  const noSanity = argValue(args, 'no-sanity') !== undefined;
  const allowStale = argValue(args, 'allow-stale') !== undefined;
  const variantName = argValue(args, 'variant');
  const variant: ModelVariant | undefined = variantName ? await loadVariant(variantName) : undefined;
  const ledgerDirArg = argValue(args, 'ledger-dir');
  const noLedger = argValue(args, 'no-ledger') !== undefined;
  const known = new Set(['only', 'fast', 'now', 'out', 'no-sanity', 'allow-stale', 'variant', 'ledger-dir', 'no-ledger']);
  const unknownArgs = args.filter((a) => !known.has(a.replace(/^--/, '').split('=')[0]));
  if (unknownArgs.length) throw new Error(`Argumentos desconocidos: ${unknownArgs.join(' ')}`);
  if (only) {
    const unknown = only.filter((id) => !COMPETITIONS.some((c) => c.id === id));
    if (unknown.length) throw new Error(`Competiciones desconocidas en --only: ${unknown.join(', ')}`);
  }

  console.log(
    `FutStat Lab · build ${now.toISOString()}${fast ? ' (rápido)' : ''}${only ? ` · solo ${only.join(', ')}` : ''}${variant ? ` · variante ${variant.name}` : ''}`,
  );
  const t0 = performance.now();
  // parámetros ajustados por el autoajuste semanal (data-store/learning/params.json; sin archivo = valores del código)
  const tuned = applyParamsFile();
  if (Object.keys(tuned).length) console.log(`  parámetros ajustados: ${Object.entries(tuned).map(([k, v]) => `${k}=${v}`).join(', ')}`);
  const stores = loadAllStores();
  if (!stores.length) {
    console.error('No hay datos en data-store/: ejecuta antes `npm run data:fetch`. No se modifica public/data.');
    return 1;
  }
  console.log(`  ✓ ${'Carga de data-store'.padEnd(40)} ${((performance.now() - t0) / 1000).toFixed(2).padStart(7)} s  ${stores.length} competiciones`);
  // con --only se publican menos competiciones: el umbral de competiciones con datos se ajusta a las pedidas
  const validate: ValidateOptions = noSanity
    ? { sanity: false }
    : {
        sanity: {
          ...(only ? { minCompetitionsWithData: Math.min(DEFAULT_SANITY.minCompetitionsWithData, only.length) } : {}),
          ...(allowStale ? { maxDataAgeHours: Infinity } : {}),
        },
      };
  // registro en vivo: se escribe solo en un build de producción completo hacia la salida por defecto (o con --ledger-dir)
  const ledgerDir = ledgerDirArg ? path.resolve(ledgerDirArg) : LEDGER_DIR;
  // un registro aparte (--ledger-dir distinto del de producción) admite cualquier --now; el de producción, solo el reloj real
  const separateLedger = !!ledgerDirArg && ledgerDir !== path.resolve(LEDGER_DIR);
  const clockSkew = Math.abs(now.getTime() - wallNow) > LEDGER_CLOCK_TOLERANCE_MS;
  const writeLedger = !noLedger && !variant && !only && !fast && (!!ledgerDirArg || outDir === path.resolve(OUTPUT_DIR)) && (!clockSkew || separateLedger);
  if (!writeLedger) {
    const why = noLedger
      ? '--no-ledger'
      : variant
        ? 'variante'
        : only
          ? '--only'
          : fast
            ? '--fast'
            : !(ledgerDirArg || outDir === path.resolve(OUTPUT_DIR))
              ? 'salida distinta de la de producción; usa --ledger-dir'
              : `--now a más de ${LEDGER_CLOCK_TOLERANCE_MS / 60_000} min del reloj del sistema; para escribir un registro aparte, --ledger-dir=<otro directorio>`;
    console.log(`  registro en vivo: solo lectura (${why})`);
  }
  let r: BuildReport;
  try {
    r = runBuild({ stores, configs: COMPETITIONS, now, only, fast, outDir, validate, variant, learning: { ledgerDir, writeLedger, stateDir: LEARNING_DIR, allowClockSkew: separateLedger, wallNow } });
  } catch (e) {
    if (e instanceof PublishRejectedError) {
      console.error(`\n✗ ${e.message}.`);
      for (const err of e.validation.errors.slice(0, 60)) console.error(`  - ${err}`);
      if (e.validation.errors.length > 60) console.error(`  … ${e.validation.errors.length - 60} errores más`);
      console.error(`Se conserva sin cambios: ${path.relative(process.cwd(), outDir) || outDir}`);
      return 1;
    }
    if (e instanceof UnsafeOutputError || e instanceof LockedError) {
      console.error(`\n✗ ${e.message}`);
      return 1;
    }
    throw e;
  }
  console.log(`\nSalida: ${path.relative(process.cwd(), r.outDir) || r.outDir}`);
  for (const [dir, e] of Object.entries(r.bytesByDir).sort((a, b) => b[1].bytes - a[1].bytes)) {
    console.log(`  ${dir.padEnd(14)} ${String(e.files).padStart(5)} archivos  ${formatBytes(e.bytes).padStart(10)}`);
  }
  console.log(`  ${'total'.padEnd(14)} ${String(r.files).padStart(5)} archivos  ${formatBytes(r.bytes).padStart(10)}`);
  const fixed = r.cleaned.droppedKeys + r.cleaned.zeroedItems + (r.cleaned.sanitizedStrings ?? 0);
  if (fixed) {
    console.warn(
      `AVISO: ${fixed} valores corregidos al publicar (no finitos, URLs no permitidas o textos saneados; p. ej. ${r.cleaned.examples.slice(0, 5).join(', ')})`,
    );
  }
  console.log(`Tiempo total: ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  return 0;
}

const isMain = (() => {
  try {
    return !!process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
  } catch {
    return false;
  }
})();

if (isMain) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (e: unknown) => {
      console.error(e instanceof Error ? (e.stack ?? e.message) : e);
      process.exitCode = 1;
    },
  );
}
