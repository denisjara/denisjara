/**
 * Puerta de calidad del almacén incremental (data-store/) antes de guardarlo en la caché de CI.
 *
 *   npx tsx scripts/check-store.ts snapshot <archivo.json> [dir]            resumen (partidos, jugadores, filas) por competición
 *   npx tsx scripts/check-store.ts check [--baseline=<archivo.json>] [dir]   valida el almacén y lo compara con el resumen
 *
 * `check` falla (código 1) si:
 *  - algún <compId>.json no se puede leer o no tiene forma de almacén (validación profunda de pipeline/store.ts);
 *  - más del 5 % de los registros de una competición están mal formados;
 *  - respecto al resumen tomado ANTES de la descarga, una competición desaparece o pierde más del 25 % de sus partidos,
 *    líneas de jugador o filas de clasificación (un fallo que vacía o recorta el almacén no debe sustituir en la caché
 *    al último almacén bueno: si esto falla, la caché no se guarda y la siguiente ejecución parte del anterior).
 * Un almacén que crece o se mantiene pasa; las podas normales (partidos de hace más de 900 días) son mucho menores.
 *
 * Subdirectorios (no son almacenes de competición; loadAllStores tampoco los lee):
 *  - ledger/: registro en vivo de predicciones (pipeline/learning/ledger.ts). Solo <AAAA-MM>.json y builds.json. Un mes
 *    ilegible, con otra forma o con entradas mal formadas, y un builds.json ilegible, son AVISOS, nunca errores: el build
 *    los tolera (un mes ilegible no se toca y sus partidos no se registran; las entradas inválidas se ignoran y se
 *    conservan tal cual) y no deben congelar la publicación. El número de registros válidos con inicio dentro de la
 *    retención (400 días contados desde ahora: la poda normal no cuenta como pérdida) entra en el resumen con la clave
 *    «ledger/» y no puede caer más del 25 %.
 *  - learning/: estado del autoajuste (params.json y tuning-log.json): ilegible o con otra forma es un AVISO (el build usa
 *    los valores del código y publica sin rondas).
 *  Cualquier otro archivo o carpeta en ellos (salvo temporales de una escritura interrumpida) es un ERROR.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { STORE_DIR } from '../pipeline/config';
import { readStoreFile } from '../pipeline/store';
import { BUILDS_FILE, LEDGER_RETENTION_DAYS, monthOf, recordProblem } from '../pipeline/learning/ledger';
import { PARAMS_FILE_NAME, TUNING_LOG_FILE_NAME } from '../pipeline/learning/params';

export interface StoreSummary {
  [compId: string]: { matches: number; players: number; standingRows: number };
}

/** Pérdida máxima tolerada entre el almacén restaurado y el que se va a guardar. */
export const MAX_SHRINK = 0.25;
/** Por debajo de estos tamaños no se comprueba la pérdida (competiciones nuevas o casi vacías). */
const MIN_FOR_SHRINK = { matches: 40, players: 200, standingRows: 8 };
const MAX_DROPPED_SHARE = 0.05;

/** Clave del registro en vivo en el resumen (no puede chocar con un id de competición). */
export const LEDGER_SUMMARY_KEY = 'ledger/';
const TMP_FILE = /\.json(\.bak)?\.(\d+\.tmp|tmp-\d+)$/;

/** Resultado de una comprobación de subdirectorio: `problems` son errores (fallan la puerta), `warnings` solo avisos. */
export interface DirCheck {
  problems: string[];
  warnings: string[];
}

/**
 * Validación ligera de data-store/ledger. Errores: solo archivos o carpetas que no deberían estar ahí. Un mes ilegible,
 * con otra forma o con entradas mal formadas, o un builds.json ilegible, son avisos (ver la cabecera). `records` =
 * registros válidos con inicio dentro de la retención en `nowMs` (la poda de LEDGER_RETENTION_DAYS no cuenta como
 * pérdida al comparar tamaños).
 */
export function checkLedgerDir(dir: string, nowMs: number = Date.now()): DirCheck & { records: number } {
  const problems: string[] = [];
  const warnings: string[] = [];
  let records = 0;
  if (!fs.existsSync(dir)) return { records, problems, warnings };
  const keepFrom = nowMs - LEDGER_RETENTION_DAYS * 86_400_000;
  for (const f of fs.readdirSync(dir).sort()) {
    const file = path.join(dir, f);
    if (TMP_FILE.test(f)) continue;
    if (!fs.statSync(file).isFile()) {
      problems.push(`ledger/${f}: entrada inesperada`);
      continue;
    }
    const mm = /^(\d{4}-\d{2})\.json$/.exec(f);
    if (f !== BUILDS_FILE && !mm) {
      problems.push(`ledger/${f}: archivo inesperado`);
      continue;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      warnings.push(`ledger/${f}: JSON ilegible (${(e as Error).message}); el build no lo modifica${mm ? ' y sus partidos no se registran' : ''}`);
      continue;
    }
    if (f === BUILDS_FILE) {
      const b = raw as { version?: unknown; builds?: unknown };
      if (b?.version !== 1 || !Array.isArray(b.builds)) warnings.push(`ledger/${f}: forma inesperada (solo es la cadencia: el siguiente build lo reescribe)`);
      continue;
    }
    const m = raw as { version?: unknown; records?: unknown };
    if (m?.version !== 1 || !m.records || typeof m.records !== 'object' || Array.isArray(m.records)) {
      warnings.push(`ledger/${f}: no tiene la forma de un mes del registro en vivo; el build no lo modifica y sus partidos no se registran`);
      continue;
    }
    const entries = Object.entries(m.records as Record<string, unknown>);
    let bad = 0;
    const examples: string[] = [];
    for (const [id, r] of entries) {
      const p = recordProblem(id, r) ?? (monthOf((r as { kickoff: string }).kickoff) !== mm![1] ? 'mes del inicio distinto del archivo' : undefined);
      if (p) {
        bad++;
        if (examples.length < 3) examples.push(`${id}: ${p}`);
      } else if (Date.parse((r as { kickoff: string }).kickoff) >= keepFrom) records++;
    }
    if (bad) warnings.push(`ledger/${f}: ${bad} de ${entries.length} registros mal formados; se ignoran y se conservan sin tocar (${examples.join('; ')})`);
  }
  return { records, problems, warnings };
}

/** Validación ligera de data-store/learning (estado del autoajuste): archivos ajenos = error; ilegible = aviso. */
export function checkLearningDir(dir: string): DirCheck {
  const problems: string[] = [];
  const warnings: string[] = [];
  if (!fs.existsSync(dir)) return { problems, warnings };
  for (const f of fs.readdirSync(dir).sort()) {
    if (TMP_FILE.test(f)) continue;
    if (f !== PARAMS_FILE_NAME && f !== TUNING_LOG_FILE_NAME) {
      problems.push(`learning/${f}: archivo inesperado`);
      continue;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    } catch (e) {
      warnings.push(`learning/${f}: JSON ilegible (${(e as Error).message})`);
      continue;
    }
    if (f === PARAMS_FILE_NAME) {
      const p = raw as { version?: unknown; overrides?: unknown; history?: unknown };
      if (p?.version !== 1 || !p.overrides || typeof p.overrides !== 'object' || Array.isArray(p.overrides) || !Array.isArray(p.history)) {
        warnings.push(`learning/${f}: forma inesperada (version 1, overrides, history)`);
      } else if (Object.values(p.overrides as Record<string, unknown>).some((v) => typeof v !== 'number' || !Number.isFinite(v))) {
        warnings.push(`learning/${f}: sobrescritura no numérica`);
      }
    } else if (!Array.isArray(raw) || raw.some((r) => !r || typeof r !== 'object' || typeof (r as { id?: unknown }).id !== 'string' || !Number.isFinite(Date.parse(String((r as { at?: unknown }).at))))) {
      warnings.push(`learning/${f}: forma inesperada (lista de rondas con id y at)`);
    } else if (!fs.existsSync(path.join(dir, PARAMS_FILE_NAME)) && raw.length > 0) {
      // estado incompleto: el build sigue con los valores del código y learn:tune se niega a ejecutar rondas
      warnings.push(`learning/${f}: registra ${raw.length} ${raw.length === 1 ? 'ronda' : 'rondas'} pero falta ${PARAMS_FILE_NAME} (el autoajuste no hará ninguna ronda hasta recuperarlo)`);
    }
  }
  return { problems, warnings };
}

const storeFiles = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^[a-z0-9-]+\.json$/.test(f)).sort() : []);

export function summarizeStore(dir: string = STORE_DIR, nowMs: number = Date.now()): { summary: StoreSummary; problems: string[]; warnings: string[] } {
  const summary: StoreSummary = {};
  const problems: string[] = [];
  const warnings: string[] = [];
  for (const f of storeFiles(dir)) {
    const compId = f.replace(/\.json$/, '');
    let raw: { matches?: unknown[]; players?: unknown[] } | undefined;
    try {
      raw = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    } catch (e) {
      problems.push(`${f}: JSON ilegible (${(e as Error).message})`);
      continue;
    }
    const r = readStoreFile(path.join(dir, f), compId);
    if (!r) {
      problems.push(`${f}: no tiene la forma de un almacén de FutStat`);
      continue;
    }
    const total = (Array.isArray(raw?.matches) ? raw.matches.length : 0) + (Array.isArray(raw?.players) ? raw.players.length : 0);
    if (total > 0 && r.dropped / total > MAX_DROPPED_SHARE) problems.push(`${f}: ${r.dropped} de ${total} registros mal formados`);
    summary[compId] = {
      matches: r.store.matches.length,
      players: r.store.players.length,
      standingRows: r.store.standings.reduce((n, g) => n + g.rows.length, 0),
    };
  }
  const ledger = checkLedgerDir(path.join(dir, 'ledger'), nowMs);
  const learning = checkLearningDir(path.join(dir, 'learning'));
  problems.push(...ledger.problems, ...learning.problems);
  warnings.push(...ledger.warnings, ...learning.warnings);
  if (fs.existsSync(path.join(dir, 'ledger'))) summary[LEDGER_SUMMARY_KEY] = { matches: ledger.records, players: 0, standingRows: 0 };
  return { summary, problems, warnings };
}

/** Problemas de "encogimiento" entre el resumen anterior (`before`) y el actual (`after`). */
export function shrinkProblems(before: StoreSummary, after: StoreSummary, maxShrink = MAX_SHRINK): string[] {
  const out: string[] = [];
  for (const [comp, b] of Object.entries(before)) {
    const a = after[comp];
    if (!a) {
      if (b.matches > 0) out.push(comp === LEDGER_SUMMARY_KEY ? `registro en vivo: ha desaparecido (antes ${b.matches} registros)` : `${comp}: el almacén ha desaparecido (antes ${b.matches} partidos)`);
      continue;
    }
    if (comp === LEDGER_SUMMARY_KEY) {
      if (b.matches >= MIN_FOR_SHRINK.matches && a.matches < b.matches * (1 - maxShrink)) out.push(`registro en vivo: ha bajado de ${b.matches} a ${a.matches} registros (más del ${Math.round(maxShrink * 100)} %)`);
      continue;
    }
    for (const k of ['matches', 'players', 'standingRows'] as const) {
      if (b[k] >= MIN_FOR_SHRINK[k] && a[k] < b[k] * (1 - maxShrink)) {
        out.push(`${comp}: ${k} ha bajado de ${b[k]} a ${a[k]} (más del ${Math.round(maxShrink * 100)} %)`);
      }
    }
  }
  return out;
}

function annotate(level: 'error' | 'warning' | 'notice', title: string, msg: string): void {
  if (process.env.GITHUB_ACTIONS === 'true') console.log(`::${level} title=${title}::${msg.replace(/\r?\n/g, ' ')}`);
  else console.log(`${level === 'error' ? 'ERROR' : 'Aviso'}: ${title}. ${msg}`);
}

export function main(args: string[]): number {
  const [cmd, ...rest] = args;
  const positional = rest.filter((a) => !a.startsWith('--'));
  if (cmd === 'snapshot') {
    const file = positional[0];
    if (!file) throw new Error('Uso: check-store.ts snapshot <archivo.json> [dir]');
    const { summary } = summarizeStore(positional[1] ?? STORE_DIR);
    fs.writeFileSync(file, JSON.stringify(summary));
    console.log(`Resumen del almacén restaurado: ${Object.keys(summary).filter((k) => k !== LEDGER_SUMMARY_KEY).length} competiciones → ${file}`);
    return 0;
  }
  if (cmd === 'check') {
    const dir = positional[0] ?? STORE_DIR;
    if (!fs.existsSync(dir)) {
      console.log('Sin almacén todavía (primera ejecución).');
      return 0;
    }
    const { summary, problems, warnings } = summarizeStore(dir);
    if (warnings.length) {
      annotate('warning', 'Registro en vivo o autoajuste con avisos', `${warnings.slice(0, 10).join('; ')}${warnings.length > 10 ? ` (y ${warnings.length - 10} más)` : ''}. No bloquea la publicación: el build lo tolera; revisa el archivo a mano.`);
    }
    const baselineArg = rest.find((a) => a.startsWith('--baseline='))?.slice('--baseline='.length);
    if (baselineArg && fs.existsSync(baselineArg)) {
      let before: StoreSummary = {};
      try {
        before = JSON.parse(fs.readFileSync(baselineArg, 'utf8')) as StoreSummary;
      } catch {
        problems.push(`resumen previo ilegible: ${baselineArg}`);
      }
      problems.push(...shrinkProblems(before, summary));
    }
    if (problems.length) {
      annotate('error', 'Almacén dañado o recortado', `${problems.slice(0, 10).join('; ')}. No se guarda en caché: la próxima ejecución parte del último almacén bueno.`);
      return 1;
    }
    const comps = Object.entries(summary).filter(([k]) => k !== LEDGER_SUMMARY_KEY);
    const totals = comps.reduce((t, [, s]) => ({ m: t.m + s.matches, p: t.p + s.players }), { m: 0, p: 0 });
    const ledgerLine = summary[LEDGER_SUMMARY_KEY] ? `, registro en vivo con ${summary[LEDGER_SUMMARY_KEY].matches} predicciones` : '';
    console.log(`Almacén correcto: ${comps.length} competiciones, ${totals.m} partidos, ${totals.p} líneas de jugador${ledgerLine}.`);
    return 0;
  }
  console.error('Uso: check-store.ts snapshot <archivo.json> [dir] | check [--baseline=<archivo.json>] [dir]');
  return 2;
}

const isMain = (() => {
  try {
    return !!process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
  } catch {
    return false;
  }
})();

if (isMain) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  }
}
