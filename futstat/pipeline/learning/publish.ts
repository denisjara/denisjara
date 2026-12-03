/**
 * public/data/learning.json (LearningFile) y el bloque de portada HomeFile.learning.
 *
 * Junta el registro en vivo (ledger.ts), el backtest walk-forward de la temporada (ctx.wf, ya calculado), el estado
 * del autoajuste semanal (data-store/learning: params.json + tuning-log.json) y la cadencia de las actualizaciones.
 * Las series «en vivo» y «reconstruido (backtest)» se publican por separado: nunca en la misma serie.
 */
import type {
  HomeLearning,
  LearningChallenger,
  LearningFile,
  LearningLink,
  LearningParam,
  LearningRound,
  LearningTuning,
  LearningUpdates,
} from '../../src/types/data';
import type { BuildContext } from '../publish/context';
import { settleDataOf } from '../analytics/settle';
import { PARAM_BY_ID, TUNABLE_PARAMS, showParam, type ParamsFile } from './params';
import { RULE, lastRound, rotationFor, type TuningRound } from './autotune';
import { LEDGER_HORIZON_DAYS, LEDGER_RETENTION_DAYS, type LedgerRecord } from './ledger';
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

/** Ronda del tuning-log en forma publicable (los NaN guardados como null se omiten). */
export function publicRound(r: TuningRound): LearningRound {
  const show = (id: string, v: number) => {
    const p = PARAM_BY_ID.get(id);
    return p ? showParam(p, v) : String(v);
  };
  const tested: LearningChallenger[] = (Array.isArray(r.tested) ? r.tested : [])
    .filter((t) => t && typeof t.paramId === 'string' && fin(t.from) && fin(t.to) && DECISIONS.has(t.decision))
    .map((t) => ({
      paramId: t.paramId,
      label: PARAM_BY_ID.get(t.paramId)?.label ?? t.paramId,
      from: t.from,
      to: t.to,
      fromText: show(t.paramId, t.from),
      toText: show(t.paramId, t.to),
      target: String(t.target ?? ''),
      select: windowOut(t.select),
      fresh: windowOut(t.fresh),
      worse: Array.isArray(t.worse) ? t.worse.filter((x): x is string => typeof x === 'string').slice(0, 30) : [],
      decision: t.decision,
      reason: String(t.reason ?? ''),
    }));
  const w = r.windows;
  const win = (x: { from?: string; to?: string; n?: number } | undefined) => ({ from: String(x?.from ?? ''), to: String(x?.to ?? ''), n: fin(x?.n) ? Math.round(x!.n) : 0 });
  return {
    id: r.id,
    at: r.at,
    slot: fin(r.slot) ? r.slot : 0,
    windows: { select: win(w?.select), fresh: win(w?.fresh) },
    tested,
    adopted: tested.filter((t) => t.decision === 'adoptado').map((t) => `${t.paramId}: ${t.fromText} → ${t.toText}`),
    seconds: fin(r.seconds) ? r.seconds : 0,
  };
}

/** Regla pre-registrada del autoajuste, en español. */
export function ruleText(): string[] {
  return [
    `Cada ${RULE.periodDays} días como mínimo se revisan 3 de los ${TUNABLE_PARAMS.length} parámetros ajustables (rotación fija de 4 semanas: cada parámetro se revisa una vez al mes).`,
    'Campeón = el modelo en producción; aspirante = el mismo modelo con un solo parámetro movido a un valor vecino de su rejilla.',
    `Selección: partidos terminados entre hace ${RULE.selectFromDays} y hace ${RULE.selectToDays} días. Ventana fresca: los últimos ${RULE.freshDays} días (nunca vistos por ninguna ronda anterior).`,
    `Medida: diferencia de error (aspirante − campeón) en las métricas objetivo del parámetro, con intervalo de confianza del 95 % remuestreando días completos (${RULE.reps} réplicas).`,
    `Sin datos si hay menos de ${RULE.minSelectN} partidos en la selección o menos de ${RULE.minFreshN} en la ventana fresca.`,
    'Se adopta solo si el intervalo de la selección queda entero por debajo de 0 (mejora significativa) también con la corrección por probar varios aspirantes a la vez (Bonferroni: con 6 aspirantes, límite del 99,6 % en lugar del 97,5 %), la ventana fresca no empeora y ninguna métrica principal empeora significativamente en ninguna de las dos ventanas.',
    'Como mucho un cambio por parámetro y ronda. Todas las rondas se publican, también las que no cambian nada.',
  ];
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
  const rounds = [...state.log]
    .filter((r) => r && typeof r.id === 'string' && Number.isFinite(Date.parse(r.at)) && Date.parse(r.at) <= now.getTime() + H)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, LEARNING_ROUNDS)
    .map(publicRound);
  const history = [...(state.params?.history ?? [])]
    .filter((h) => Number.isFinite(Date.parse(h.at)) && fin(h.from) && fin(h.to))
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

/** Cadencia de las actualizaciones a partir de los builds registrados (+ este). */
export function updatesOf(builds: readonly string[], generatedAt: string, dataUpdatedAt: string | undefined, now: Date): LearningUpdates {
  const times = [...new Set([...builds, generatedAt])]
    .map((b) => Date.parse(b))
    .filter((t) => Number.isFinite(t) && t <= now.getTime() + 60_000)
    .sort((a, b) => b - a);
  const out: LearningUpdates = { generatedAt, recentBuilds: times.slice(0, LEARNING_BUILDS).map((t) => new Date(t).toISOString()) };
  if (dataUpdatedAt) out.dataUpdatedAt = dataUpdatedAt;
  const week = times.filter((t) => t >= now.getTime() - 7 * DAY_MS);
  if (week.length >= 2) {
    const gaps = week.slice(1).map((t, i) => (week[i] - t) / H).sort((a, b) => a - b);
    const mid = gaps.length >> 1;
    out.medianGapHours = Math.round((gaps.length % 2 ? gaps[mid] : (gaps[mid - 1] + gaps[mid]) / 2) * 100) / 100;
    out.maxGapHours = Math.round(gaps[gaps.length - 1] * 100) / 100;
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
  // solo lo registrado hasta `now` (un build con --now en el pasado no ve registros posteriores)
  const all = [...input.records].filter((r) => Date.parse(r.firstRecordedAt) <= now);
  // una liquidación posterior a `now` (build con --now en el pasado) aún no se conocía: cuenta como pendiente
  const settledItems = all
    .map((r) => (r.result && Date.parse(r.result.at) <= now ? scoredFromRecord(r) : undefined))
    .filter((x): x is ScoredItem => !!x && x.t <= now)
    .sort((a, b) => a.t - b.t);
  const pending = all.length - settledItems.length;
  const since = all.length ? new Date(Math.min(...all.map((r) => Date.parse(r.firstRecordedAt)))).toISOString() : undefined;
  const last7 = settledItems.filter((i) => i.t >= now - 7 * DAY_MS);
  const live: LearningFile['live'] = {
    kind: 'en-vivo',
    label: LIVE_LABEL,
    records: all.length,
    settled: settledItems.length,
    pending,
    weeks: weeklyScores(settledItems, LEARNING_WEEKS),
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
  const backtest: LearningFile['backtest'] = { kind: 'reconstruido', label: BACKTEST_LABEL, weeks: weeklyScores(bt, LEARNING_WEEKS) };
  const btTotals = scoresOf(bt);
  if (btTotals) backtest.totals = btTotals;

  const tuning = tuningOf(input.tuning, input.active, input.now);
  const notes: string[] = [
    `«${LIVE_LABEL}»: cada actualización anota las probabilidades publicadas de los partidos de los próximos ${LEDGER_HORIZON_DAYS} días; al empezar el partido el registro se congela y ya no cambia. Se liquida a 90 minutos (sin prórroga). Se conservan ${LEDGER_RETENTION_DAYS} días.`,
    `«${BACKTEST_LABEL}»: predicciones recalculadas para partidos ya jugados con datos anteriores a cada partido (walk-forward). Es una reconstrucción, no un registro previo: por eso se muestra aparte y nunca en la misma serie.`,
    'El mercado es la cuota 1X2 sin margen (método de Shin) de la última actualización antes del partido, comparado en los MISMOS partidos; no siempre es la cuota de cierre.',
    'El error de una semana sube o baja también por azar y por la dificultad de los partidos (más sorpresas = más error para todos): la comparación con el mercado y los intervalos de confianza separan la mejora real del ruido.',
  ];
  if (!settledItems.length) notes.push('El registro en vivo aún no tiene partidos terminados: hasta entonces solo hay datos reconstruidos.');
  if (!tuning.rounds.length) notes.push('Todavía no se ha hecho ninguna ronda de autoajuste.');
  else if (!tuning.history.length) notes.push('Ninguna ronda ha encontrado todavía un cambio que mejore de forma significativa: el modelo sigue con los valores del código.');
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
  if (r) {
    const text = r.adopted.length
      ? `Ronda ${r.id}: adoptado ${r.adopted.join(', ')}.`
      : r.tested.length && r.tested.every((t) => t.decision === 'sin datos')
        ? `Ronda ${r.id}: sin datos suficientes, no se cambia nada.`
        : `Ronda ${r.id}: ${r.tested.length} pruebas, ninguna mejora significativa; no se cambia nada.`;
    out.lastRound = { id: r.id, at: r.at, adopted: r.adopted.length, tested: r.tested.length, text };
  }
  return out;
}
