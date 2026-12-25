/**
 * Métricas del historial de predicciones (página «Aprendizaje»).
 *
 *  - EN VIVO: registros liquidados del registro en vivo (ledger.ts): lo publicado ANTES de cada partido.
 *  - RECONSTRUIDO: backtest walk-forward de la temporada actual (ctx.wf, ya calculado en el build).
 * Las dos series se calculan con las MISMAS funciones pero nunca se mezclan.
 *
 * Por semana ISO (lunes UTC, por inicio del partido) y por versión del modelo: n, acierto 1X2, RPS, Brier, log-loss;
 * RPS del mercado sin margen (Shin, como el modelo) en los mismos partidos cuando hay cuotas; Brier/acierto de
 * más/menos 2,5 y ambos marcan; Brier medio de córners y tarjetas en las líneas del banco; calibración (1X2 y más de
 * 2,5); tendencia: 4 últimas semanas frente a las 4 anteriores con IC bootstrap por días de la diferencia.
 */
import type {
  CalibrationBin,
  LearningScores,
  LearningTrend,
  LearningVersionRow,
  LearningWeek,
  Prob1X2,
} from '../../src/types/data';
import { LEARNING_VERSION_RE } from '../../src/types/data';
import { argmax3, brier3, calibration, devig, logLoss3, mulberry32, rps3 } from '../../src/lib/models';
import { LEDGER_STAT_LINES, splitVersion, type LedgerRecord } from './ledger';

const DAY_MS = 86_400_000;

/** Una predicción liquidada (en vivo o reconstruida), en forma común. */
export interface ScoredItem {
  /** inicio (ms) */
  t: number;
  p: Prob1X2;
  /** resultado a 90': 0 local, 1 empate, 2 visitante */
  outcome: 0 | 1 | 2;
  hg: number;
  ag: number;
  /** 1X2 del mercado sin margen (si había cuotas) */
  market?: Prob1X2;
  over25?: number;
  btts?: number;
  /** Brier medio en las líneas del banco (si hay predicción y dato) */
  cornersBrier?: number;
  cardsBrier?: number;
  version?: string;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : NaN);
const r5 = (x: number) => Math.round(x * 1e5) / 1e5;

/** 1X2 sin margen de unas cuotas decimales (Shin), o undefined. */
export function marketProbs(home?: number, draw?: number, away?: number): Prob1X2 | undefined {
  if (!(home! > 1 && draw! > 1 && away! > 1)) return undefined;
  const [h, d, a] = devig([home!, draw!, away!], 'shin');
  if (![h, d, a].every((x) => Number.isFinite(x) && x > 0)) return undefined;
  const s = h + d + a;
  return { home: h / s, draw: d / s, away: a / s };
}

function lineBrier(over: Record<string, number> | undefined, lines: readonly number[], actual: number | undefined): number | undefined {
  if (!over || actual === undefined) return undefined;
  const bs: number[] = [];
  for (const l of lines) {
    const p = over[String(l)];
    if (typeof p !== 'number') return undefined;
    bs.push((p - (actual > l ? 1 : 0)) ** 2);
  }
  return mean(bs);
}

/** Registro liquidado → ítem puntuable (undefined si aún no tiene resultado o está anulado: `closed`). */
export function scoredFromRecord(r: LedgerRecord): ScoredItem | undefined {
  const s = r.result;
  if (!s || r.closed) return undefined;
  const [h, d, a] = r.pred.p;
  const tot = h + d + a;
  const p = { home: h / tot, draw: d / tot, away: a / tot };
  const item: ScoredItem = {
    t: Date.parse(r.kickoff),
    p,
    outcome: s.hg > s.ag ? 0 : s.hg === s.ag ? 1 : 2,
    hg: s.hg,
    ag: s.ag,
    over25: r.pred.goals['2.5'],
    btts: r.pred.btts,
    version: r.modelVersion,
  };
  const mk = marketProbs(r.market?.home, r.market?.draw, r.market?.away);
  if (mk) item.market = mk;
  const cb = lineBrier(r.pred.stats?.corners?.over, LEDGER_STAT_LINES.corners, s.corners);
  if (cb !== undefined) item.cornersBrier = cb;
  const kb = lineBrier(r.pred.stats?.cards?.over, LEDGER_STAT_LINES.cards, s.cards);
  if (kb !== undefined) item.cardsBrier = kb;
  return item;
}

function binScore(rows: { p: number; y: 0 | 1 }[]): { n: number; brier: number; accuracy: number } | undefined {
  if (!rows.length) return undefined;
  return {
    n: rows.length,
    brier: r5(mean(rows.map((r) => (r.p - r.y) ** 2))),
    accuracy: r5(mean(rows.map((r) => ((r.p >= 0.5 ? 1 : 0) === r.y ? 1 : 0)))),
  };
}

/** Puntuaciones de un conjunto (undefined si está vacío). */
export function scoresOf(items: readonly ScoredItem[]): LearningScores | undefined {
  if (!items.length) return undefined;
  const out: LearningScores = {
    n: items.length,
    accuracy: r5(mean(items.map((i) => (argmax3(i.p) === i.outcome ? 1 : 0)))),
    rps: r5(mean(items.map((i) => rps3(i.p, i.outcome)))),
    brier: r5(mean(items.map((i) => brier3(i.p, i.outcome)))),
    logLoss: r5(mean(items.map((i) => logLoss3(i.p, i.outcome)))),
  };
  const mk = items.filter((i) => i.market);
  if (mk.length) {
    out.market = {
      n: mk.length,
      rps: r5(mean(mk.map((i) => rps3(i.market!, i.outcome)))),
      accuracy: r5(mean(mk.map((i) => (argmax3(i.market!) === i.outcome ? 1 : 0)))),
      modelRps: r5(mean(mk.map((i) => rps3(i.p, i.outcome)))),
      modelAccuracy: r5(mean(mk.map((i) => (argmax3(i.p) === i.outcome ? 1 : 0)))),
    };
  }
  const ou = binScore(items.filter((i) => typeof i.over25 === 'number').map((i) => ({ p: i.over25!, y: (i.hg + i.ag > 2.5 ? 1 : 0) as 0 | 1 })));
  if (ou) out.ou25 = ou;
  const bt = binScore(items.filter((i) => typeof i.btts === 'number').map((i) => ({ p: i.btts!, y: (i.hg > 0 && i.ag > 0 ? 1 : 0) as 0 | 1 })));
  if (bt) out.btts = bt;
  const co = items.filter((i) => i.cornersBrier !== undefined);
  if (co.length) out.corners = { n: co.length, brier: r5(mean(co.map((i) => i.cornersBrier!))) };
  const ca = items.filter((i) => i.cardsBrier !== undefined);
  if (ca.length) out.cards = { n: ca.length, brier: r5(mean(ca.map((i) => i.cardsBrier!))) };
  return out;
}

// ---------------------------------------------------------------------------
// Semanas ISO
// ---------------------------------------------------------------------------

/** Lunes (ms, 00:00 UTC) de la semana del instante. */
export function mondayOf(t: number): number {
  const d = new Date(t);
  const day = (d.getUTCDay() + 6) % 7;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - day * DAY_MS;
}

/** Semana ISO 8601 ("2026-W49") del instante (UTC). */
export function isoWeek(t: number): string {
  const monday = mondayOf(t);
  const thursday = new Date(monday + 3 * DAY_MS);
  const year = thursday.getUTCFullYear();
  const jan4 = Date.UTC(year, 0, 4);
  const week1 = mondayOf(jan4);
  const w = Math.round((monday - week1) / (7 * DAY_MS)) + 1;
  return `${year}-W${String(w).padStart(2, '0')}`;
}

const dayStr = (t: number) => new Date(t).toISOString().slice(0, 10);

/**
 * Puntuaciones por semana ISO, la más reciente PRIMERO (máx. `max`). from/to son siempre el lunes y el domingo de la
 * semana completa; con `asOf` (ms, el generatedAt publicado), una semana que aún no había terminado lleva `partial: true`
 * (solo cuenta los partidos jugados hasta entonces: «en curso»).
 */
export function weeklyScores(items: readonly ScoredItem[], max = 26, asOf?: number): LearningWeek[] {
  const byWeek = new Map<number, ScoredItem[]>();
  for (const i of items) {
    const k = mondayOf(i.t);
    (byWeek.get(k) ?? byWeek.set(k, []).get(k)!).push(i);
  }
  return [...byWeek.keys()]
    .sort((a, b) => b - a)
    .slice(0, max)
    .map((k) => {
      const w: LearningWeek = { week: isoWeek(k), from: dayStr(k), to: dayStr(k + 6 * DAY_MS), ...scoresOf(byWeek.get(k)!)! };
      if (asOf !== undefined && isPartialWeek(k, asOf)) w.partial = true;
      return w;
    });
}

/** ¿La semana del lunes `monday` (ms) aún no había terminado en `asOf` (ms)? */
export function isPartialWeek(monday: number, asOf: number): boolean {
  return monday + 7 * DAY_MS > asOf;
}

/** Versión publicable: «código+parámetros» válida o, si no (registro anómalo), un grupo común «desconocida». */
export const UNKNOWN_VERSION = 'desconocida+desconocida';
const publicVersion = (v: string | undefined): string => (typeof v === 'string' && LEARNING_VERSION_RE.test(v) ? v : UNKNOWN_VERSION);

/** Puntuaciones por versión del modelo, la más reciente (por último partido) PRIMERO (máx. `max`). */
export function versionScores(items: readonly ScoredItem[], max = 12): LearningVersionRow[] {
  const byV = new Map<string, ScoredItem[]>();
  for (const i of items) {
    const v = publicVersion(i.version);
    (byV.get(v) ?? byV.set(v, []).get(v)!).push(i);
  }
  return [...byV.entries()]
    .map(([version, xs]) => {
      const ts = xs.map((x) => x.t);
      const last = Math.max(...ts);
      return { last, row: { version, ...splitVersion(version), from: dayStr(Math.min(...ts)), to: dayStr(last), ...scoresOf(xs)! } };
    })
    .sort((a, b) => b.last - a.last || a.row.version.localeCompare(b.row.version))
    .slice(0, max)
    .map((x) => x.row);
}

/** Calibración del 1X2 (las 3 clases) y de más de 2,5 (10 tramos). */
export function calibrationOf(items: readonly ScoredItem[]): { x12: CalibrationBin[]; ou25: CalibrationBin[] } {
  const x12: { p: number; y: 0 | 1 }[] = [];
  for (const i of items) {
    x12.push({ p: i.p.home, y: i.outcome === 0 ? 1 : 0 }, { p: i.p.draw, y: i.outcome === 1 ? 1 : 0 }, { p: i.p.away, y: i.outcome === 2 ? 1 : 0 });
  }
  const ou = items.filter((i) => typeof i.over25 === 'number').map((i) => ({ p: i.over25!, y: (i.hg + i.ag > 2.5 ? 1 : 0) as 0 | 1 }));
  const rnd = (bins: CalibrationBin[]) => bins.map((b) => ({ ...b, predicted: r5(b.predicted), observed: r5(b.observed) }));
  return { x12: rnd(calibration(x12)), ou25: rnd(calibration(ou)) };
}

// ---------------------------------------------------------------------------
// Tendencia: últimas 4 semanas frente a las 4 anteriores
// ---------------------------------------------------------------------------

/** partidos mínimos en CADA ventana para dar veredicto */
export const TREND_MIN_N = 100;
export const TREND_WINDOW_DAYS = 28;
export const TREND_REPS = 1000;
export const TREND_SEED = 20261203;

/**
 * IC bootstrap 95 % (percentiles) de mean(b) − mean(a), remuestreando DÍAS completos en cada ventana por separado.
 */
export function bootstrapDiffByDay(a: readonly { day: string; v: number }[], b: readonly { day: string; v: number }[], reps = TREND_REPS, seed = TREND_SEED): { diff: number; lo: number; hi: number } {
  const group = (xs: readonly { day: string; v: number }[]) => {
    const m = new Map<string, { s: number; n: number }>();
    for (const x of xs) {
      const e = m.get(x.day) ?? { s: 0, n: 0 };
      e.s += x.v;
      e.n++;
      m.set(x.day, e);
    }
    return [...m.keys()].sort().map((k) => m.get(k)!);
  };
  const da = group(a);
  const db = group(b);
  const diff = mean(b.map((x) => x.v)) - mean(a.map((x) => x.v));
  if (!da.length || !db.length) return { diff: NaN, lo: NaN, hi: NaN };
  const rng = mulberry32(seed);
  const draw = (days: { s: number; n: number }[]) => {
    let s = 0;
    let n = 0;
    for (let i = 0; i < days.length; i++) {
      const d = days[Math.floor(rng() * days.length)];
      s += d.s;
      n += d.n;
    }
    return n ? s / n : 0;
  };
  const res: number[] = [];
  for (let r = 0; r < reps; r++) res.push(draw(db) - draw(da));
  res.sort((x, y) => x - y);
  const q = (p: number) => res[Math.min(res.length - 1, Math.max(0, Math.floor(p * (res.length - 1))))];
  return { diff, lo: q(0.025), hi: q(0.975) };
}

function trendOf(
  metric: LearningTrend['metric'],
  label: string,
  items: readonly ScoredItem[],
  value: (i: ScoredItem) => number | undefined,
  now: number,
  minN = TREND_MIN_N,
): LearningTrend {
  const recentFrom = now - TREND_WINDOW_DAYS * DAY_MS;
  const prevFrom = now - 2 * TREND_WINDOW_DAYS * DAY_MS;
  const pick = (from: number, to: number) =>
    items
      .filter((i) => i.t >= from && i.t < to)
      .map((i) => ({ day: dayStr(i.t), v: value(i) }))
      .filter((x): x is { day: string; v: number } => typeof x.v === 'number' && Number.isFinite(x.v));
  const recent = pick(recentFrom, now);
  const previous = pick(prevFrom, recentFrom);
  const win = (xs: { v: number }[], from: number, to: number) => ({ from: dayStr(from), to: dayStr(to - 1), n: xs.length, value: xs.length ? r5(mean(xs.map((x) => x.v))) : 0 });
  const out: LearningTrend = {
    metric,
    label,
    recent: win(recent, recentFrom, now),
    previous: win(previous, prevFrom, recentFrom),
    verdict: 'sin datos',
    text: '',
  };
  if (recent.length < minN || previous.length < minN) {
    out.text = `Aún no hay datos suficientes (${recent.length} y ${previous.length} partidos; hacen falta ${minN} en cada periodo de 4 semanas).`;
    return out;
  }
  // el veredicto se decide con los valores YA redondeados (los publicados): nunca «mejora» con un IC alto que se lee 0
  const raw = bootstrapDiffByDay(previous, recent);
  const ci = { diff: r5(raw.diff) || 0, lo: r5(raw.lo) || 0, hi: r5(raw.hi) || 0 };
  out.diff = ci.diff;
  out.ciLow = ci.lo;
  out.ciHigh = ci.hi;
  const f = (x: number) => (x >= 0 ? '+' : '−') + Math.abs(x).toFixed(4).replace('.', ',');
  const range = `diferencia ${f(ci.diff)}, IC 95 % [${f(ci.lo)}; ${f(ci.hi)}]`;
  if (ci.hi < 0) {
    out.verdict = 'mejora';
    out.text = `Mejora: las últimas 4 semanas tienen menos error que las 4 anteriores (${range}).`;
  } else if (ci.lo > 0) {
    out.verdict = 'empeora';
    out.text = `Empeora: las últimas 4 semanas tienen más error que las 4 anteriores (${range}).`;
  } else {
    out.verdict = 'sin cambio claro';
    out.text = `Sin cambio claro: la diferencia entre las últimas 4 semanas y las 4 anteriores cabe en el azar (${range}).`;
  }
  return out;
}

/**
 * Tendencias: RPS del modelo y RPS del modelo menos RPS del mercado en los mismos partidos (controla la dificultad de
 * cada semana: con más sorpresas sube el error de los dos).
 */
export function trendsOf(items: readonly ScoredItem[], now: number): LearningTrend[] {
  return [
    trendOf('rps', 'RPS del 1X2 (menos es mejor)', items, (i) => rps3(i.p, i.outcome), now),
    trendOf('rpsVsMarket', 'RPS del modelo − RPS del mercado (menos es mejor)', items, (i) => (i.market ? rps3(i.p, i.outcome) - rps3(i.market, i.outcome) : undefined), now),
  ];
}
