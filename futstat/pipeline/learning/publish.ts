/**
 * public/data/learning.json (LearningFile) y el bloque de portada HomeFile.learning.
 *
 * Junta el registro en vivo (ledger.ts), el backtest walk-forward de la temporada (ctx.wf, ya calculado), el estado
 * del autoajuste semanal (data-store/learning: params.json + tuning-log.json) y la cadencia de las actualizaciones.
 * Las series «en vivo» y «reconstruido (backtest)» se publican por separado: nunca en la misma serie.
 */
import {
  LEARNING_MAX_GAP_HOURS,
  LEARNING_PARAM_ID_RE,
  type HomeLearning,
  type LearningChallenger,
  type LearningFile,
  type LearningLink,
  type LearningParam,
  type LearningRound,
  type LearningTuning,
  type LearningUpdates,
} from '../../src/types/data';
import type { BuildContext } from '../publish/context';
import { settleDataOf } from '../analytics/settle';
import { PARAM_BY_ID, ROTATION_SLOTS, TUNABLE_PARAMS, showParam, type ParamsFile } from './params';
import { RULE, lastRound, rotationFor, type TuningRound } from './autotune';
import {
  LEDGER_HORIZON_DAYS,
  LEDGER_RESCHEDULE_TOLERANCE_HOURS,
  LEDGER_RETENTION_DAYS,
  LEDGER_VOID_AFTER_DAYS,
  outcomeOf,
  type LedgerRecord,
} from './ledger';
import { calibrationOf, mondayOf, scoredFromRecord, scoresOf, trendsOf, versionScores, weeklyScores, type ScoredItem } from './track';

const DAY_MS = 86_400_000;
const H = 3_600_000;
export const LEARNING_WEEKS = 26;
export const LEARNING_ROUNDS = 12;
export const LEARNING_VERSIONS = 12;
export const LEARNING_BUILDS = 48;

export const LIVE_LABEL = 'En vivo (registrado antes del partido)';
export const BACKTEST_LABEL = 'Reconstruido (backtest)';

export const LEARNING_LINKS: LearningLink[] = [
  { label: 'Pronósticos del día', route: '/hoy', description: 'Historial fuera de muestra de la selección diaria por mercados.' },
  { label: 'Cuota alta 6+', route: '/cuota-alta', description: 'Récord de las apuestas de cuota 6 o más, con su ROI real.' },
  { label: 'Combinada 6', route: '/combinada-6', description: 'Combinadas de cuota ~6 resueltas día a día.' },
  { label: 'Alta confianza', route: '/confianza', description: 'Acierto de los picks de alta confianza en el holdout.' },
  { label: 'Modelo y backtest', route: '/modelo', description: 'Metodología, parámetros activos y backtest por competición.' },
];

/** Predicciones walk-forward de la temporada actual (backtest), liquidadas a 90', de las últimas `weeks` semanas. */
export function backtestItems(ctx: Pick<BuildContext, 'allMatches' | 'wf' | 'now'>, weeks = LEARNING_WEEKS): ScoredItem[] {
  const from = mondayOf(ctx.now) - (weeks - 1) * 7 * DAY_MS;
  const out: ScoredItem[] = [];
  for (const m of ctx.allMatches) {
    const wf = ctx.wf.get(m.id);
    if (!wf || !m.currentSeason) continue;
    const t = Date.parse(m.date);
    if (!(t >= from && t < ctx.now)) continue;
    const d = settleDataOf(m);
    if (!d) continue;
    const item: ScoredItem = { t, p: wf.p, outcome: d.hg > d.ag ? 0 : d.hg === d.ag ? 1 : 2, hg: d.hg, ag: d.ag, over25: wf.over25, btts: wf.btts };
    const mk = wf.sources?.market;
    if (mk && [mk.home, mk.draw, mk.away].every((x) => Number.isFinite(x) && x > 0)) item.market = mk;
    out.push(item);
  }
  return out;
}

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** Redondeo a 5 decimales (el del JsonWriter) sin «-0»: lo publicado es exactamente lo que se valida. */
const r5 = (x: number) => Math.round(x * 1e5) / 1e5 || 0;

function windowOut(w: { delta?: unknown; ciLow?: unknown; ciHigh?: unknown; n?: unknown } | undefined): LearningChallenger['select'] {
  const out: LearningChallenger['select'] = { n: fin(w?.n) ? Math.max(0, Math.round(w!.n as number)) : 0 };
  if (fin(w?.delta)) out.delta = r5(w!.delta as number);
  if (fin(w?.ciLow) && fin(w?.ciHigh) && (w!.ciLow as number) <= (w!.ciHigh as number)) {
    out.ciLow = r5(w!.ciLow as number);
    out.ciHigh = r5(w!.ciHigh as number);
  }
  return out;
}

const DECISIONS = new Set(['adoptado', 'rechazado', 'sin datos']);
const isoOk = (x: unknown): x is string => typeof x === 'string' && Number.isFinite(Date.parse(x));
const nonBlank = (x: unknown): x is string => typeof x === 'string' && x.trim() !== '';

/** ¿Un aspirante del tuning-log cumple lo que exige el validador a lo publicado? (si no, no se publica) */
function publishableChallenger(t: TuningRound['tested'][number] | undefined): boolean {
  if (!t || typeof t.paramId !== 'string' || !LEARNING_PARAM_ID_RE.test(t.paramId)) return false;
  if (!fin(t.from) || !fin(t.to) || t.from === t.to || !DECISIONS.has(t.decision)) return false;
  if (t.decision !== 'adoptado') return true;
  // una «adopción» sin la evidencia de la regla (registro anómalo) no se publica como tal
  const sel = windowOut(t.select);
  const fr = windowOut(t.fresh);
  return sel.ciHigh !== undefined && sel.ciHigh <= 0 && fr.delta !== undefined && fr.delta <= 0 && !(Array.isArray(t.worse) && t.worse.length);
}

/**
 * Ronda del tuning-log en forma publicable (los NaN guardados como null se omiten). Un parámetro que ya no está en el
 * registro se publica con su id como etiqueta y su valor sin formato.
 */
export function publicRound(r: TuningRound): LearningRound {
  const show = (id: string, v: number) => {
    const p = PARAM_BY_ID.get(id);
    return p ? showParam(p, v) : String(v);
  };
  // como mucho una adopción publicada por parámetro y ronda (el validador rechaza más) y 40 aspirantes
  const adoptedIds = new Set<string>();
  const kept = (Array.isArray(r.tested) ? r.tested : []).filter(publishableChallenger).filter((t) => {
    if (t.decision !== 'adoptado') return true;
    if (adoptedIds.has(t.paramId)) return false;
    adoptedIds.add(t.paramId);
    return true;
  });
  const tested: LearningChallenger[] = kept.slice(0, 40).map((t) => ({
    paramId: t.paramId,
    label: PARAM_BY_ID.get(t.paramId)?.label ?? t.paramId,
    from: t.from,
    to: t.to,
    fromText: show(t.paramId, t.from),
    toText: show(t.paramId, t.to),
    target: String(t.target ?? ''),
    select: windowOut(t.select),
    fresh: windowOut(t.fresh),
    worse: Array.isArray(t.worse) ? t.worse.filter(nonBlank).slice(0, 30) : [],
    decision: t.decision,
    reason: String(t.reason ?? ''),
  }));
  const w = r.windows;
  const win = (x: { from?: string; to?: string; n?: number } | undefined) => ({
    from: isoOk(x?.from) ? x!.from : '',
    to: isoOk(x?.to) ? x!.to : '',
    n: fin(x?.n) ? Math.max(0, Math.round(x!.n)) : 0,
  });
  return {
    id: r.id,
    at: r.at,
    slot: Number.isInteger(r.slot) && r.slot >= 0 && r.slot < ROTATION_SLOTS ? r.slot : 0,
    windows: { select: win(w?.select), fresh: win(w?.fresh) },
    tested,
    adopted: tested.filter((t) => t.decision === 'adoptado').map((t) => `${t.paramId}: ${t.fromText} → ${t.toText}`),
    seconds: fin(r.seconds) && r.seconds >= 0 ? r.seconds : 0,
  };
}

/** Parámetros por turno de la rotación: «3» si todos los turnos tienen los mismos, si no «entre a y b». */
function perSlotText(): string {
  const counts = Array.from({ length: ROTATION_SLOTS }, (_, s) => TUNABLE_PARAMS.filter((p) => p.slot === s).length);
  const lo = Math.min(...counts);
  const hi = Math.max(...counts);
  return lo === hi ? String(lo) : `entre ${lo} y ${hi}`;
}

/** Regla pre-registrada del autoajuste (con sus enmiendas), en español. */
export function ruleText(): string[] {
  return [
    `Cada ${RULE.periodDays} días como mínimo se revisan ${perSlotText()} de los ${TUNABLE_PARAMS.length} parámetros ajustables en una rotación fija de ${ROTATION_SLOTS} turnos (turno = semanas completas desde el lunes 29-dic-2025, UTC, módulo ${ROTATION_SLOTS}): cada parámetro se revisa una vez cada ${ROTATION_SLOTS} semanas.`,
    'Campeón = el modelo en producción; aspirante = el mismo modelo con un solo parámetro movido a un valor vecino de su rejilla.',
    `Selección: partidos terminados entre hace ${RULE.selectFromDays} y hace ${RULE.selectToDays} días. Ventana fresca: los últimos ${RULE.freshDays} días (nunca vistos por ninguna ronda anterior).`,
    `Medida: diferencia de error (aspirante − campeón) en las métricas objetivo del parámetro, con intervalo de confianza del 95 % remuestreando días completos (${RULE.reps} réplicas).`,
    `Sin datos si hay menos de ${RULE.minSelectN} partidos en la selección o menos de ${RULE.minFreshN} en la ventana fresca.`,
    'Se adopta solo si el intervalo de la selección queda entero por debajo de 0 (mejora significativa) también con la corrección por probar varios aspirantes a la vez (Bonferroni: con 6 aspirantes, límite del 99,6 % en lugar del 97,5 %), la ventana fresca no empeora y ninguna métrica principal empeora significativamente en ninguna de las dos ventanas.',
    `Como mucho un cambio por ronda (enmienda 2, 3-dic-2026; antes, uno por parámetro). Aquí se muestran las últimas ${LEARNING_ROUNDS} rondas; el registro completo se guarda con los datos del proyecto.`,
  ];
}

/** «1 prueba» / «6 pruebas». */
const pruebas = (n: number) => `${n} ${n === 1 ? 'prueba' : 'pruebas'}`;

/**
 * Resumen en español de una ronda a partir de sus decisiones (la portada; la página usa la MISMA redacción en
 * src/app/lib/learning.ts → roundSummary):
 *  - con adopción: «Adoptado: <etiqueta> <de> → <a>.» (varias, separadas por «; »);
 *  - si k ≥ 1 aspirantes tenían el IC de la selección entero por debajo de 0 pero se rechazaron: «k de n pruebas
 *    mejoraron su objetivo pero no superaron las demás comprobaciones; no se cambia nada.» (k = 1: «mejoró … superó»);
 *  - si todas son «sin datos»: «Sin datos suficientes en las n pruebas; no se cambia nada.» (n = 1: «en la única prueba»);
 *  - si no: «n pruebas, ninguna mejora significativa; no se cambia nada.» (n = 1: «1 prueba, …»).
 */
export function roundSummaryText(tested: readonly Pick<LearningChallenger, 'label' | 'fromText' | 'toText' | 'decision' | 'select'>[]): string {
  const n = tested.length;
  const adopted = tested.filter((t) => t.decision === 'adoptado');
  if (adopted.length) return `Adoptado: ${adopted.map((t) => `${t.label} ${t.fromText} → ${t.toText}`).join('; ')}.`;
  const k = tested.filter((t) => t.decision === 'rechazado' && typeof t.select.ciHigh === 'number' && t.select.ciHigh < 0).length;
  if (k >= 1) {
    return `${k} de ${pruebas(n)} ${k === 1 ? 'mejoró su objetivo pero no superó' : 'mejoraron su objetivo pero no superaron'} las demás comprobaciones; no se cambia nada.`;
  }
  if (n >= 1 && tested.every((t) => t.decision === 'sin datos')) {
    return n === 1 ? 'Sin datos suficientes en la única prueba; no se cambia nada.' : `Sin datos suficientes en las ${n} pruebas; no se cambia nada.`;
  }
  return `${pruebas(n)}, ninguna mejora significativa; no se cambia nada.`;
}

export interface TuningState {
  params: ParamsFile | null;
  log: TuningRound[];
}

/** Bloque del autoajuste. `active` = sobrescrituras activas en ESTE build (lo que de verdad se usó). */
export function tuningOf(state: TuningState, active: Readonly<Record<string, number>>, now: Date): LearningTuning {
  const params: LearningParam[] = TUNABLE_PARAMS.map((p) => {
    const value = active[p.id] ?? p.codeDefault;
    return {
      id: p.id,
      label: p.label,
      description: p.description,
      value,
      default: p.codeDefault,
      valueText: showParam(p, value),
      defaultText: showParam(p, p.codeDefault),
      tuned: value !== p.codeDefault,
      slot: p.slot,
    };
  });
  const seen = new Set<string>();
  // una ronda mal formada del tuning-log (sin id, fecha o ventanas legibles) no se publica: nunca bloquea la publicación
  const windowsOk = (r: TuningRound) => [r.windows?.select?.from, r.windows?.select?.to, r.windows?.fresh?.from, r.windows?.fresh?.to].every(isoOk);
  const rounds = [...state.log]
    .filter((r) => r && nonBlank(r.id) && isoOk(r.at) && Date.parse(r.at) <= now.getTime() + H && windowsOk(r))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)))
    .slice(0, LEARNING_ROUNDS)
    .map(publicRound);
  // historial: también parámetros que ya no están en el registro (etiqueta = id); lo que el validador rechazaría no se publica
  const history = [...(state.params?.history ?? [])]
    .filter((h) => h && isoOk(h.at) && fin(h.from) && fin(h.to) && typeof h.paramId === 'string' && LEARNING_PARAM_ID_RE.test(h.paramId) && nonBlank(h.roundId))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, 50)
    .map((h) => ({ at: h.at, paramId: h.paramId, label: PARAM_BY_ID.get(h.paramId)?.label ?? h.paramId, from: h.from, to: h.to, roundId: h.roundId }));
  const last = lastRound(state.log);
  const out: LearningTuning = { params, rounds, history, nextParams: [], rule: ruleText() };
  const due = last ? new Date(Math.max(Date.parse(last.at) + RULE.periodDays * DAY_MS, now.getTime())) : now;
  if (last) out.nextDue = new Date(Date.parse(last.at) + RULE.periodDays * DAY_MS).toISOString();
  out.nextParams = rotationFor(due).params.map((p) => p.id);
  return out;
}

/**
 * Cadencia de las actualizaciones a partir de los builds registrados (+ este). `recordedSince` = el build más antiguo
 * que conserva el registro (builds.json, este incluido; con el registro vacío, este build): antes de esa hora no se sabe
 * nada, así que la página no puede hablar de «los últimos 7 días» si el registro es más corto.
 */
export function updatesOf(builds: readonly string[], generatedAt: string, dataUpdatedAt: string | undefined, now: Date): LearningUpdates {
  const times = [...new Set([...builds, generatedAt])]
    .map((b) => Date.parse(b))
    .filter((t) => Number.isFinite(t) && t <= now.getTime() + 60_000)
    .sort((a, b) => b - a);
  const oldest = times[times.length - 1];
  const gen = Date.parse(generatedAt);
  // nunca posterior a generatedAt ni a ningún build publicado (el validador lo exige)
  const recordedSince = oldest !== undefined && !(Number.isFinite(gen) && gen < oldest) ? new Date(oldest).toISOString() : generatedAt;
  const out: LearningUpdates = { generatedAt, recentBuilds: times.slice(0, LEARNING_BUILDS).map((t) => new Date(t).toISOString()), recordedSince };
  if (dataUpdatedAt) out.dataUpdatedAt = dataUpdatedAt;
  // huecos solo dentro de los últimos 7 días: nunca más de LEARNING_MAX_GAP_HOURS (168 h), el tope del contrato
  const week = times.filter((t) => t >= now.getTime() - 7 * DAY_MS);
  if (week.length >= 2) {
    const gaps = week.slice(1).map((t, i) => (week[i] - t) / H).sort((a, b) => a - b);
    const mid = gaps.length >> 1;
    const h2 = (x: number) => Math.min(LEARNING_MAX_GAP_HOURS, Math.round(x * 100) / 100);
    out.medianGapHours = h2(gaps.length % 2 ? gaps[mid] : (gaps[mid - 1] + gaps[mid]) / 2);
    out.maxGapHours = h2(gaps[gaps.length - 1]);
  }
  return out;
}

export interface LearningInput {
  now: Date;
  generatedAt: string;
  records: Iterable<LedgerRecord>;
  backtest: ScoredItem[];
  tuning: TuningState;
  active: Readonly<Record<string, number>>;
  builds: readonly string[];
  dataUpdatedAt?: string;
}

/** learning.json completo. */
export function buildLearningFile(input: LearningInput): LearningFile {
  const now = input.now.getTime();
  // semanas «en curso»: las que no habían terminado al publicar (generatedAt, lo que ve el validador)
  const gen = Date.parse(input.generatedAt);
  const asOf = Number.isFinite(gen) ? gen : now;
  // solo lo registrado hasta `now` (un build con --now en el pasado no ve registros posteriores)
  const all = [...input.records].filter((r) => Date.parse(r.firstRecordedAt) <= now);
  // cada registro es exactamente uno de: liquidado, pendiente o anulado (outcomeOf); una liquidación posterior a `now`
  // (build con --now en el pasado) aún no se conocía. Los anulados no entran en ninguna métrica.
  const settledItems: ScoredItem[] = [];
  let pending = 0;
  let voided = 0;
  for (const r of all) {
    const o = outcomeOf(r, now);
    const item = o === 'liquidado' ? scoredFromRecord(r) : undefined;
    if (item && item.t <= now) settledItems.push(item);
    else if (o === 'pendiente') pending++;
    else voided++;
  }
  settledItems.sort((a, b) => a.t - b.t);
  const since = all.length ? new Date(Math.min(...all.map((r) => Date.parse(r.firstRecordedAt)))).toISOString() : undefined;
  const last7 = settledItems.filter((i) => i.t >= now - 7 * DAY_MS);
  const live: LearningFile['live'] = {
    kind: 'en-vivo',
    label: LIVE_LABEL,
    records: all.length,
    settled: settledItems.length,
    pending,
    voided,
    weeks: weeklyScores(settledItems, LEARNING_WEEKS, asOf),
    byVersion: versionScores(settledItems, LEARNING_VERSIONS),
    calibration: calibrationOf(settledItems),
    trend: trendsOf(settledItems, now),
  };
  if (since) live.since = since;
  const totals = scoresOf(settledItems);
  if (totals) live.totals = totals;
  const l7 = scoresOf(last7);
  if (l7) live.last7 = l7;

  const bt = input.backtest.filter((i) => i.t < now).sort((a, b) => a.t - b.t);
  const backtest: LearningFile['backtest'] = { kind: 'reconstruido', label: BACKTEST_LABEL, weeks: weeklyScores(bt, LEARNING_WEEKS, asOf) };
  const btTotals = scoresOf(bt);
  if (btTotals) backtest.totals = btTotals;

  const tuning = tuningOf(input.tuning, input.active, input.now);
  const notes: string[] = [
    `«${LIVE_LABEL}»: cada actualización anota las probabilidades publicadas de los partidos de los próximos ${LEDGER_HORIZON_DAYS} días; al empezar el partido el registro se congela y ya no cambia. Se conservan ${LEDGER_RETENTION_DAYS} días.`,
    `«${BACKTEST_LABEL}»: predicciones recalculadas para partidos ya jugados con datos anteriores a cada partido (walk-forward). Es una reconstrucción, no un registro previo: por eso se muestra aparte y nunca en la misma serie.`,
    'Las dos series se puntúan con el resultado a 90 minutos (sin prórroga ni penaltis), como las casas de apuestas: un partido que la ficha da como acierto por lo que pasó en la prórroga cuenta aquí con el marcador del minuto 90.',
    `Anuladas (no entran en ninguna métrica): partidos aplazados, cancelados o que empezaron antes de la hora anunciada, partidos que se jugaron a más de ${LEDGER_RESCHEDULE_TOLERANCE_HOURS} horas del inicio con el que se congeló la predicción (reprogramados), predicciones actualizadas cuando el partido ya había empezado (empezó antes de la hora anunciada sin que el dato lo reflejara a tiempo) y partidos sin resultado ${LEDGER_VOID_AFTER_DAYS} días después de su inicio.`,
    'El mercado es la cuota 1X2 sin margen (método de Shin) de la última actualización antes del partido, comparado en los MISMOS partidos; no siempre es la cuota de cierre.',
    'El error de una semana sube o baja también por azar y por la dificultad de los partidos (más sorpresas = más error para todos): la comparación con el mercado y los intervalos de confianza separan la mejora real del ruido.',
  ];
  if ([...live.weeks, ...backtest.weeks].some((w) => w.partial)) notes.push('La semana en curso solo incluye los partidos jugados hasta esta actualización: sus cifras se completarán al terminar la semana.');
  if (!settledItems.length) notes.push('El registro en vivo aún no tiene partidos terminados: hasta entonces solo hay datos reconstruidos.');
  if (!tuning.rounds.length) notes.push('Todavía no se ha hecho ninguna ronda de autoajuste.');
  else if (!tuning.history.length) notes.push('Ninguna ronda ha adoptado todavía ningún cambio: el modelo sigue con los valores del código.');
  return {
    generatedAt: input.generatedAt,
    live,
    backtest,
    tuning,
    updates: updatesOf(input.builds, input.generatedAt, input.dataUpdatedAt, input.now),
    links: LEARNING_LINKS,
    notes,
  };
}

/** Bloque de portada. */
export function homeLearning(f: LearningFile): HomeLearning {
  const out: HomeLearning = { settled: f.live.settled };
  const l = f.live.last7;
  if (l) {
    out.live7 = { n: l.n, accuracy: l.accuracy, rps: l.rps };
    if (l.market) {
      out.live7.marketN = l.market.n;
      out.live7.marketAccuracy = l.market.accuracy;
      out.live7.modelAccuracyOnMarket = l.market.modelAccuracy;
    }
  }
  const r = f.tuning.rounds[0];
  if (r) out.lastRound = { id: r.id, at: r.at, adopted: r.adopted.length, tested: r.tested.length, text: roundSummaryText(r.tested) };
  return out;
}
