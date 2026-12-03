/**
 * Autoajuste semanal campeón/aspirante de los parámetros del modelo (registro en params.ts).
 *
 * ===================================================================================================================
 * REGLA PRE-REGISTRADA (escrita el 2026-12-03, ANTES de ejecutar ninguna ronda; no se cambia después de ver
 * resultados: si hiciera falta, se añade una enmienda con fecha y motivo debajo, sin borrar esto)
 * ===================================================================================================================
 *  1. Cuándo. Hay ronda si la última ronda registrada en data-store/learning/tuning-log.json tiene 7 días o más (o con
 *     --force). Sin ronda, no se toca nada.
 *  2. Ventanas (inicio del partido, UTC; partidos terminados con resultado a 90' y predicción walk-forward):
 *       selección  = [ahora − 63 d, ahora − 7 d)
 *       fresca     = [max(ahora − 7 d, instante de la ronda anterior), ahora)
 *     La fresca de una ronda nunca la ha visto ninguna ronda anterior (ni como selección ni como fresca): las ventanas
 *     frescas son disjuntas entre rondas y disjuntas de la selección de su ronda.
 *  3. Qué se prueba. Rotación fija de 4 rondas (ROTATION_SLOTS) por semana ISO: semana k ⇒ parámetros con slot =
 *     k mod 4 (3 parámetros por ronda; cada uno se revisa una semana de cada cuatro). Para cada parámetro, sus DOS
 *     vecinos en la rejilla del valor campeón (uno en los extremos). Campeón = producción con las sobrescrituras
 *     vigentes (params.json); aspirante = campeón con ese único parámetro cambiado (mismo código que el build).
 *  4. Medida. Δ = pérdida del aspirante − pérdida del campeón (negativo = mejora) en las métricas objetivo del
 *     parámetro (media de sus Δ; solo en su segmento si lo tiene), con IC 95 % bootstrap remuestreando DÍAS completos
 *     (1.000 réplicas, semilla fija), en las dos ventanas. n = partidos con dato de las métricas objetivo.
 *  5. Decisión de cada aspirante, en este orden:
 *       «sin datos»  si n de selección < MIN_SELECT_N (300) o n de la fresca < MIN_FRESH_N (60);
 *       «rechazado»  si el IC de selección no queda entero por debajo de 0 (IC alto ≥ 0);
 *       «rechazado»  si en la fresca Δ > 0 (estimación puntual);
 *       «rechazado»  si alguna métrica principal del banco (MAIN_METRICS y PLAYER_METRICS, toda la ventana) es
 *                    significativamente PEOR (IC bajo > 0) en la selección o en la fresca;
 *       «adoptado»   en otro caso.
 *     Como mucho UNA adopción por parámetro y ronda: si sus dos vecinos pasan, el de Δ de selección más negativo; el
 *     otro queda «rechazado» (motivo: el otro vecino es mejor). Parámetros distintos de la misma ronda se adoptan a la
 *     vez (actúan en partes distintas de la predicción).
 *  6. Registro. Cada ronda (también sin adopciones y con «sin datos») se añade a tuning-log.json; cada adopción se
 *     añade al historial de params.json y pasa a ser el campeón desde el siguiente build.
 *  Todo es determinista con los mismos datos y la misma fecha (salvo los segundos de ejecución).
 * ===================================================================================================================
 * ENMIENDA 1 (2026-12-03, tras la ronda r-2026-12-03, que no adoptó nada; sus decisiones no cambian con ella).
 *   Motivo: comparaciones múltiples. Cada ronda prueba ~6 aspirantes y la fresca solo exige Δ ≤ 0 (una moneda al aire
 *   si el efecto real es nulo). Simulación placebo con datos REALES (Δ por partido de los aspirantes reales de elo.k y
 *   stats.priorN, players.rateHalfLifeDays y props.oppAgN con el signo de cada día invertido al azar ⇒ efecto
 *   verdadero 0, mismas colas y estructura por día; 1.000 réplicas): P(IC 95 % de selección < 0) = 2,9–4,3 % por
 *   aspirante (nominal 2,5 %: el bootstrap por percentiles con ~56 días es algo optimista) y P(adoptar el parámetro)
 *   = 1,4–3,0 % ⇒ ≈ 4–9 % de rondas con una adopción falsa (≈ 2–5 al año).
 *   Cambio (Bonferroni en la selección): además del IC 95 %, el cuantil (1 − 0,025/m) del mismo bootstrap de la
 *   selección (m = aspirantes probados en la ronda, m ≥ 1) debe quedar por debajo de 0 (`ciHighAdj`); con la ronda
 *   típica (m = 6), cuantil 99,58 %. Se comprueba justo después del IC 95 % (punto 5, segundo «rechazado»). Con la
 *   misma simulación: P(adoptar el parámetro) = 0,3–1,0 % ⇒ ≈ 1–3 % de rondas. Una mejora real como la de
 *   stats.priorN 40 → 32 en r-2026-12-03 (z ≈ 6) sigue pasando este filtro.
 * ===================================================================================================================
 */
import fs from 'node:fs';
import path from 'node:path';
import { mulberry32 } from '../../src/lib/models';
import {
  MAIN_METRICS,
  PLAYER_METRICS,
  SEGMENTS,
  bootstrapByDay,
  metricItems,
  runVariant,
  windowPairs,
  type EvalData,
  type MatchInfo,
  type MetricItem,
  type VariantRun,
  type WindowSpec,
} from '../experiments/bench';
import { PRODUCTION_VARIANT } from '../experiments/types';
import { withOverrides } from './overrides';
import {
  LEARNING_DIR,
  PARAM_BY_ID,
  ROTATION_SLOTS,
  TUNABLE_PARAMS,
  TUNING_LOG_FILE_NAME,
  gridIndex,
  neighbours,
  readParamsFile,
  showParam,
  writeJsonAtomic,
  writeParamsFile,
  type ParamsFile,
  type TunableParam,
} from './params';

const DAY_MS = 86_400_000;

/** Constantes de la regla pre-registrada (ver cabecera). */
export const RULE = {
  /** días mínimos entre rondas */
  periodDays: 7,
  /** selección = [ahora − selectFromDays, ahora − selectToDays) */
  selectFromDays: 63,
  selectToDays: 7,
  /** fresca = [max(ahora − freshDays, ronda anterior), ahora) */
  freshDays: 7,
  /** partidos mínimos con dato de las métricas objetivo (en su segmento) */
  minSelectN: 300,
  minFreshN: 60,
  /** réplicas y semilla del bootstrap por días (las del banco) */
  reps: 1000,
  seed: 20261121,
  /** enmienda 1: α unilateral de la familia de aspirantes de una ronda (Bonferroni: cuantil 1 − familyAlpha/m) */
  familyAlpha: 0.025,
} as const;

/** Cuantil del bootstrap de la selección que debe quedar < 0 con m aspirantes en la ronda (enmienda 1). */
export function adjustedQuantile(m: number): number {
  return 1 - RULE.familyAlpha / Math.max(1, Math.floor(m));
}

/** Lunes de la semana ISO 1 de 2026: origen del índice de semanas de la rotación. */
const ROTATION_EPOCH = Date.UTC(2025, 11, 29);

// ---------------------------------------------------------------------------
// Estado (tuning-log.json)
// ---------------------------------------------------------------------------

export type Decision = 'adoptado' | 'rechazado' | 'sin datos';

export interface TestedChallenger {
  paramId: string;
  from: number;
  to: number;
  /** métricas objetivo (y segmento) en texto */
  target: string;
  /** ciHighAdj: cuantil corregido por comparaciones múltiples (enmienda 1; ausente en rondas anteriores) */
  select: { delta: number; ciLow: number; ciHigh: number; n: number; ciHighAdj?: number; adjQ?: number };
  fresh: { delta: number; ciLow: number; ciHigh: number; n: number };
  /** métricas principales significativamente peores («Etiqueta (ventana)») */
  worse: string[];
  decision: Decision;
  reason: string;
}

export interface TuningRound {
  id: string;
  at: string;
  windows: { select: { from: string; to: string; n: number }; fresh: { from: string; to: string; n: number } };
  /** ronda de la rotación y parámetros revisados */
  slot: number;
  params: string[];
  /** sobrescrituras del campeón al empezar la ronda */
  champion: Record<string, number>;
  tested: TestedChallenger[];
  /** «paramId: de → a» */
  adopted: string[];
  seconds: number;
}

export function readTuningLog(dir: string = LEARNING_DIR): TuningRound[] {
  const f = path.join(dir, TUNING_LOG_FILE_NAME);
  if (!fs.existsSync(f)) return [];
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (!Array.isArray(raw)) return [];
    return raw.filter((r): r is TuningRound => !!r && typeof r === 'object' && typeof r.id === 'string' && Number.isFinite(Date.parse(r.at)));
  } catch {
    return [];
  }
}

/** Última ronda (por instante). */
export function lastRound(log: readonly TuningRound[]): TuningRound | undefined {
  let best: TuningRound | undefined;
  for (const r of log) if (!best || Date.parse(r.at) > Date.parse(best.at)) best = r;
  return best;
}

/** ¿Toca ronda? */
export function isDue(log: readonly TuningRound[], now: Date, force = false): { due: boolean; reason: string } {
  const last = lastRound(log);
  if (force) return { due: true, reason: 'forzada (--force)' };
  if (!last) return { due: true, reason: 'primera ronda' };
  const days = (now.getTime() - Date.parse(last.at)) / DAY_MS;
  if (days >= RULE.periodDays) return { due: true, reason: `última ronda hace ${days.toFixed(1)} días` };
  return { due: false, reason: `última ronda (${last.id}) hace ${days.toFixed(1)} días; la siguiente a partir del ${new Date(Date.parse(last.at) + RULE.periodDays * DAY_MS).toISOString().slice(0, 16)}Z` };
}

/** Índice de semana ISO (lunes UTC) desde ROTATION_EPOCH. */
export function isoWeekIndex(now: Date): number {
  const day = (now.getUTCDay() + 6) % 7; // 0 = lunes
  const monday = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - day * DAY_MS;
  return Math.floor((monday - ROTATION_EPOCH) / (7 * DAY_MS));
}

/** Ronda de la rotación y parámetros que se revisan en la semana de `now`. */
export function rotationFor(now: Date): { slot: number; params: TunableParam[] } {
  const slot = ((isoWeekIndex(now) % ROTATION_SLOTS) + ROTATION_SLOTS) % ROTATION_SLOTS;
  return { slot, params: TUNABLE_PARAMS.filter((p) => p.slot === slot) };
}

/** Ventanas de selección y fresca (ms, [from, to)). */
export function roundWindows(now: Date, last?: Pick<TuningRound, 'at'>): { select: { from: number; to: number }; fresh: { from: number; to: number } } {
  const t = now.getTime();
  const freshFrom = Math.max(t - RULE.freshDays * DAY_MS, last ? Date.parse(last.at) : -Infinity);
  return {
    select: { from: t - RULE.selectFromDays * DAY_MS, to: t - RULE.selectToDays * DAY_MS },
    fresh: { from: Math.min(freshFrom, t), to: t },
  };
}

/** Identificador de ronda: r-AAAA-MM-DD (con sufijo -2, -3… si ya existe). */
export function roundId(now: Date, log: readonly TuningRound[]): string {
  const base = `r-${now.toISOString().slice(0, 10)}`;
  const ids = new Set(log.map((r) => r.id));
  if (!ids.has(base)) return base;
  for (let k = 2; ; k++) if (!ids.has(`${base}-${k}`)) return `${base}-${k}`;
}

// ---------------------------------------------------------------------------
// Estadística
// ---------------------------------------------------------------------------

export interface CompositeCI {
  delta: number;
  ciLow: number;
  ciHigh: number;
  /** partidos con dato (distintos) */
  n: number;
  /** cuantil `adjQ` del mismo bootstrap (enmienda 1); solo si se pide */
  ciHighAdj?: number;
}

/**
 * Δ medio de varias métricas (media de los Δ medios de cada una) con IC bootstrap remuestreando DÍAS completos: en
 * cada réplica se sortean los días (los mismos para todas las métricas) y se promedia el Δ de cada métrica. Con una
 * sola métrica coincide exactamente con bootstrapByDay del banco (misma semilla y mismo sorteo).
 */
export function compositeCI(perKey: readonly (readonly MetricItem[])[], reps: number = RULE.reps, seed: number = RULE.seed, adjQ?: number): CompositeCI {
  const keys = perKey.filter((xs) => xs.length > 0);
  const n = new Set(keys.flatMap((xs) => xs.map((x) => x.matchId))).size;
  if (!keys.length) return adjQ === undefined ? { delta: NaN, ciLow: NaN, ciHigh: NaN, n: 0 } : { delta: NaN, ciLow: NaN, ciHigh: NaN, n: 0, ciHighAdj: NaN };
  const dayIdx = new Map<string, number>();
  for (const d of [...new Set(keys.flatMap((xs) => xs.map((x) => x.day)))].sort()) dayIdx.set(d, dayIdx.size);
  const D = dayIdx.size;
  const s = keys.map(() => new Float64Array(D));
  const c = keys.map(() => new Float64Array(D));
  keys.forEach((xs, k) => {
    for (const x of xs) {
      const i = dayIdx.get(x.day)!;
      s[k][i] += x.v - x.b;
      c[k][i] += 1;
    }
  });
  const point = keys.reduce((acc, xs) => acc + xs.reduce((a, x) => a + (x.v - x.b), 0) / xs.length, 0) / keys.length;
  const rng = mulberry32(seed);
  const res: number[] = [];
  const ss = new Float64Array(keys.length);
  const cc = new Float64Array(keys.length);
  for (let r = 0; r < reps; r++) {
    ss.fill(0);
    cc.fill(0);
    for (let j = 0; j < D; j++) {
      const i = Math.floor(rng() * D);
      for (let k = 0; k < keys.length; k++) {
        ss[k] += s[k][i];
        cc[k] += c[k][i];
      }
    }
    let tot = 0;
    let m = 0;
    for (let k = 0; k < keys.length; k++) {
      if (cc[k] > 0) {
        tot += ss[k] / cc[k];
        m++;
      } else if (keys.length === 1) m++; // como bootstrapByDay: réplica sin datos = 0
    }
    res.push(m ? tot / m : 0);
  }
  res.sort((a, b) => a - b);
  const q = (p: number) => res[Math.min(res.length - 1, Math.max(0, Math.floor(p * (res.length - 1))))];
  const out: CompositeCI = { delta: point, ciLow: q(0.025), ciHigh: q(0.975), n };
  if (adjQ !== undefined) out.ciHighAdj = q(Math.max(0.975, adjQ));
  return out;
}

/** Evaluación de un aspirante en una ventana. */
export interface WindowEval extends CompositeCI {
  /** métricas principales significativamente peores (IC bajo > 0) */
  worse: string[];
}

/** Regla de decisión de un aspirante (sin la elección entre vecinos), puntos 5 de la cabecera. */
export function decide(select: WindowEval, fresh: WindowEval): { decision: Decision; reason: string } {
  const f = (x: number) => (Number.isFinite(x) ? x.toFixed(5) : '—');
  if (!(select.n >= RULE.minSelectN)) return { decision: 'sin datos', reason: `selección con ${select.n} partidos con dato (< ${RULE.minSelectN})` };
  if (!(fresh.n >= RULE.minFreshN)) return { decision: 'sin datos', reason: `ventana fresca con ${fresh.n} partidos con dato (< ${RULE.minFreshN})` };
  if (!(select.ciHigh < 0)) {
    return { decision: 'rechazado', reason: `selección: Δ ${f(select.delta)} con IC [${f(select.ciLow)}; ${f(select.ciHigh)}], no es una mejora significativa` };
  }
  // enmienda 1: corrección por comparaciones múltiples (si la evaluación la trae; sin ella, la regla original)
  if (select.ciHighAdj !== undefined && !(select.ciHighAdj < 0)) {
    return {
      decision: 'rechazado',
      reason: `selección: Δ ${f(select.delta)} con IC 95 % [${f(select.ciLow)}; ${f(select.ciHigh)}], pero con la corrección por probar varios aspirantes a la vez el límite alto es ${f(select.ciHighAdj)} (no queda por debajo de 0): la mejora puede ser suerte`,
    };
  }
  if (!(fresh.delta <= 0)) return { decision: 'rechazado', reason: `mejora en la selección pero no en la ventana fresca (Δ ${f(fresh.delta)})` };
  const worse = [...select.worse, ...fresh.worse];
  if (worse.length) return { decision: 'rechazado', reason: `empeora significativamente: ${worse.join(', ')}` };
  return { decision: 'adoptado', reason: `selección Δ ${f(select.delta)} [${f(select.ciLow)}; ${f(select.ciHigh)}], fresca Δ ${f(fresh.delta)}, nada significativamente peor` };
}

/** Elección entre vecinos: como mucho un «adoptado» por parámetro (el de Δ de selección más negativo). */
export function pickBest(tested: TestedChallenger[]): TestedChallenger[] {
  const byParam = new Map<string, TestedChallenger[]>();
  for (const t of tested) (byParam.get(t.paramId) ?? byParam.set(t.paramId, []).get(t.paramId)!).push(t);
  for (const list of byParam.values()) {
    const ok = list.filter((t) => t.decision === 'adoptado').sort((a, b) => a.select.delta - b.select.delta || a.to - b.to);
    for (const t of ok.slice(1)) {
      t.decision = 'rechazado';
      t.reason = `también pasa la regla, pero el otro vecino (${ok[0].to}) mejora más en la selección (Δ ${ok[0].select.delta.toFixed(5)} frente a ${t.select.delta.toFixed(5)})`;
    }
  }
  return tested;
}

const LABEL_BY_KEY = new Map<string, string>([...MAIN_METRICS, ...PLAYER_METRICS].map((m) => [m.key, m.label]));

export function targetText(p: TunableParam): string {
  const seg = p.segment ? ` · segmento ${SEGMENTS.find((s) => s.id === p.segment)?.label ?? p.segment}` : '';
  return `${p.target.map((k) => LABEL_BY_KEY.get(k) ?? k).join(' + ')}${seg}`;
}

/** Evalúa un aspirante frente al campeón en una ventana. */
export function evalWindow(p: TunableParam, champion: VariantRun, run: VariantRun, infos: Map<string, MatchInfo>, w: WindowSpec, adjQ?: number): WindowEval {
  const { pairs } = windowPairs(champion, run, infos, w);
  const seg = p.segment ? SEGMENTS.find((s) => s.id === p.segment) : undefined;
  if (p.segment && !seg) throw new Error(`${p.id}: segmento desconocido ${p.segment}`);
  const targetPairs = seg ? pairs.filter((x) => seg.test(x.i, x.b)) : pairs;
  const targetItems = metricItems(targetPairs);
  const target = compositeCI(p.target.map((k) => targetItems.find((m) => m.key === k)?.items ?? []), RULE.reps, RULE.seed, adjQ);
  const worse: string[] = [];
  for (const m of metricItems(pairs)) {
    if (!m.items.length) continue;
    const ci = bootstrapByDay(m.items.map((x) => ({ day: x.day, diff: x.v - x.b })), RULE.reps, RULE.seed);
    if (ci.lo > 0) worse.push(`${m.label} (${w.label})`);
  }
  return { ...target, worse };
}

// ---------------------------------------------------------------------------
// Ronda
// ---------------------------------------------------------------------------

export interface RoundOptions {
  now: Date;
  data: EvalData;
  /** sobrescrituras del campeón */
  champion: Record<string, number>;
  log: readonly TuningRound[];
  /** parámetros a revisar (por defecto los de la rotación de la semana) */
  params?: TunableParam[];
  progress?: (msg: string) => void;
}

/** Partidos terminados con inicio en [from, to). */
function finishedIdsIn(data: EvalData, from: number, to: number): Set<string> {
  const out = new Set<string>();
  for (const s of data.stores) {
    for (const m of s.matches) {
      const t = Date.parse(m.date);
      if (m.status === 'finished' && m.score && t >= from && t < to) out.add(m.id);
    }
  }
  return out;
}

/** Ejecuta una ronda completa (sin escribir nada). */
export function runRound(o: RoundOptions): { round: TuningRound; newOverrides: Record<string, number> } {
  const t0 = performance.now();
  const say = o.progress ?? (() => {});
  const last = lastRound(o.log);
  const win = roundWindows(o.now, last);
  const rot = rotationFor(o.now);
  const params = o.params ?? rot.params;
  const selectSpec: WindowSpec = { name: 'seleccion', label: 'selección', from: win.select.from, to: win.select.to, season: 'any' };
  const freshSpec: WindowSpec = { name: 'fresca', label: 'fresca', from: win.fresh.from, to: win.fresh.to, season: 'any' };
  const ids = finishedIdsIn(o.data, win.select.from, win.fresh.to);
  const runOpts = { onlyIds: ids, pastSeasonsFrom: new Date(win.select.from).toISOString() };

  const champion = withOverrides(o.champion, () => runVariant(PRODUCTION_VARIANT, o.data, runOpts));
  const infos = champion.infos!;
  say(`campeón: ${champion.rows.size} partidos predichos en las ventanas (${champion.seconds.toFixed(1)} s)`);
  const count = (w: WindowSpec) => [...infos.values()].filter((i) => champion.rows.has(i.id) && i.t >= w.from && i.t < w.to).length;

  const tested: TestedChallenger[] = [];
  // enmienda 1: m = aspirantes de la ronda (todos los vecinos de todos los parámetros revisados)
  const adjQ = adjustedQuantile(params.reduce((m, p) => m + neighbours(p, o.champion[p.id] ?? p.codeDefault).length, 0));
  for (const p of params) {
    const from = o.champion[p.id] ?? p.codeDefault;
    if (gridIndex(p, from) < 0) throw new Error(`${p.id}: el campeón ${from} no está en la rejilla`);
    for (const to of neighbours(p, from)) {
      const parts = { ratings: !p.affects.ratings, dc: !p.affects.dc, stats: !p.affects.stats, players: !p.affects.players };
      const run = withOverrides({ ...o.champion, [p.id]: to }, () => runVariant(PRODUCTION_VARIANT, o.data, { ...runOpts, infos, reuse: champion, reuseParts: parts }));
      const sel = evalWindow(p, champion, run, infos, selectSpec, adjQ);
      const fr = evalWindow(p, champion, run, infos, freshSpec);
      const d = decide(sel, fr);
      tested.push({
        paramId: p.id,
        from,
        to,
        target: targetText(p),
        select: { delta: sel.delta, ciLow: sel.ciLow, ciHigh: sel.ciHigh, n: sel.n, ciHighAdj: sel.ciHighAdj, adjQ },
        fresh: { delta: fr.delta, ciLow: fr.ciLow, ciHigh: fr.ciHigh, n: fr.n },
        worse: [...sel.worse, ...fr.worse],
        decision: d.decision,
        reason: d.reason,
      });
      say(`  ${p.id} ${showParam(p, from)} → ${showParam(p, to)}: ${d.decision} · selección Δ ${sel.delta.toFixed(5)} [${sel.ciLow.toFixed(5)}; ${sel.ciHigh.toFixed(5)}] n ${sel.n} · fresca Δ ${fr.delta.toFixed(5)} n ${fr.n} (${run.seconds.toFixed(1)} s)${d.decision === 'rechazado' ? ` — ${d.reason}` : ''}`);
    }
  }
  pickBest(tested);
  const newOverrides = { ...o.champion };
  const adopted: string[] = [];
  for (const t of tested) {
    if (t.decision !== 'adoptado') continue;
    newOverrides[t.paramId] = t.to;
    adopted.push(`${t.paramId}: ${t.from} → ${t.to}`);
  }
  // el valor del código no se guarda como sobrescritura
  for (const [id, v] of Object.entries(newOverrides)) if (PARAM_BY_ID.get(id)?.codeDefault === v) delete newOverrides[id];
  const round: TuningRound = {
    id: roundId(o.now, o.log),
    at: o.now.toISOString(),
    windows: {
      select: { from: new Date(win.select.from).toISOString(), to: new Date(win.select.to).toISOString(), n: count(selectSpec) },
      fresh: { from: new Date(win.fresh.from).toISOString(), to: new Date(win.fresh.to).toISOString(), n: count(freshSpec) },
    },
    slot: rot.slot,
    params: params.map((p) => p.id),
    champion: { ...o.champion },
    tested,
    adopted,
    seconds: Math.round((performance.now() - t0) / 100) / 10,
  };
  return { round, newOverrides: Object.fromEntries(Object.entries(newOverrides).sort((a, b) => a[0].localeCompare(b[0]))) };
}

/** Aplica el resultado de una ronda al estado (params.json + tuning-log.json) en memoria. */
export function nextState(prev: ParamsFile | null, log: readonly TuningRound[], round: TuningRound, newOverrides: Record<string, number>): { params: ParamsFile; log: TuningRound[] } {
  const history = [...(prev?.history ?? [])];
  for (const t of round.tested) if (t.decision === 'adoptado') history.push({ at: round.at, paramId: t.paramId, from: t.from, to: t.to, roundId: round.id });
  return {
    params: { version: 1, updatedAt: round.adopted.length || !prev ? round.at : prev.updatedAt, overrides: newOverrides, history },
    log: [...log, round],
  };
}

/** Escribe el estado. */
export function writeState(state: { params: ParamsFile; log: TuningRound[] }, dir: string = LEARNING_DIR): void {
  writeParamsFile(state.params, dir);
  writeJsonAtomic(path.join(dir, TUNING_LOG_FILE_NAME), state.log);
}

/** Lee el estado completo. */
export function readState(dir: string = LEARNING_DIR): { params: ParamsFile | null; overrides: Record<string, number>; warnings: string[]; log: TuningRound[] } {
  const r = readParamsFile(dir);
  return { params: r.file, overrides: r.overrides, warnings: r.warnings, log: readTuningLog(dir) };
}
