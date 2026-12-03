/**
 * Registro EN VIVO de predicciones (data-store/ledger/<AAAA-MM>.json, por mes del inicio del partido).
 *
 * Cada build (npm run data:build) anota, para cada partido todavía programado que empieza en los próximos
 * LEDGER_HORIZON_DAYS días, las probabilidades que publica en su ficha (public/data/matches/<id>.json) en ese momento:
 * 1X2, más/menos 1,5/2,5/3,5 goles, ambos marcan, λ, totales de córners/tarjetas/faltas/tiros/tiros a puerta en las
 * líneas del banco de pruebas y la foto de las cuotas 1X2 y más/menos si las hay. Es el historial PROSPECTIVO del
 * modelo: lo que se dijo antes del partido, sin reconstrucciones.
 *
 * REGLA DE CONGELACIÓN (no se cambia):
 *  - Un registro solo se crea o se actualiza si `ahora < inicio` y el partido sigue «programado». Un partido que se ve
 *    por primera vez después de su inicio NUNCA se registra.
 *  - Desde `ahora >= inicio` (inicio guardado en el registro) el registro queda congelado: ningún build posterior lo
 *    modifica, salvo para añadir la liquidación. Si antes del inicio el partido deja de estar programado (aplazado,
 *    cancelado, empezado antes de hora) se marca `closed` una sola vez y queda congelado igual.
 *  - Liquidación a 90' (como las casas y el banco de pruebas: settleDataOf / extraSettleDataOf): goles a 90' (prórroga
 *    reconstruida con los eventos de gol; si no cuadran, no se liquida), córners, tarjetas, faltas, tiros y tiros a
 *    puerta solo sin prórroga. Una liquidación nunca se sobrescribe; solo se completan después estadísticas que
 *    faltaban (ESPN publica a veces el resumen del partido más tarde que el marcador).
 *  - ANULADOS (no entran en ninguna métrica; cada registro es exactamente uno de: liquidado, pendiente o anulado):
 *      a) un registro `closed` (dejó de estar programado antes del inicio) NUNCA se liquida, aunque el partido se juegue
 *         después con el mismo id;
 *      b) si cuando llega el resultado el inicio del partido en el almacén está a más de
 *         LEDGER_RESCHEDULE_TOLERANCE_HOURS horas del inicio congelado (reprogramado después de congelarse, p. ej.
 *         movido más allá del horizonte mientras seguía «programado»), se marca `closed = { at, reason: 'reprogramado' }`
 *         y no se liquida; y si la última actualización del registro es del inicio REAL del partido o posterior (empezó
 *         antes del inicio congelado sin que el almacén lo reflejara a tiempo: un build lo vio «programado» ya en juego),
 *         se marca `closed = { at, reason: LATE_RECORD_REASON }` y no se liquida (nada registrado después del inicio
 *         cuenta, también cuando el partido empezó antes de lo anunciado);
 *      c) un registro sin resultado LEDGER_VOID_AFTER_DAYS días después de su inicio se PUBLICA como anulado (no se
 *         escribe nada: si el resultado llega después y no aplica b, se liquida con normalidad). Ver outcomeOf.
 *  - Reloj: un build con fecha anterior al último build registrado, o (salvo allowClockSkew: registro aparte con
 *    --ledger-dir, tests) a más de LEDGER_CLOCK_TOLERANCE_MS del reloj del sistema, lee el registro pero NO lo escribe.
 *    Así un --now en el pasado no anota «predicciones» con el almacén de hoy (partidos ya jugados vueltos a «programado»
 *    y cuotas posteriores) y un --now en el futuro no deja el registro en solo lectura hasta que el reloj lo alcance. Las
 *    marcas de builds.json y los recordedAt posteriores al reloj del sistema se ignoran al decidirlo.
 *
 * Escritura atómica por archivo (temporal + fsync + rename, como store.ts) y SOLO después de publicar con éxito: si la
 * validación rechaza el build, nada de lo que no se publicó entra en el registro. Un mes ilegible no se toca nunca
 * (se avisa y sus partidos no se registran). Las entradas de un mes legible con forma inválida (o en el mes equivocado,
 * o repetidas) se ignoran con un aviso pero se CONSERVAN tal cual al reescribir el mes, y sus partidos no se registran:
 * el registro no se puede regenerar, así que nunca se borra historia por un cambio de validación o una edición a mano.
 * Retención: LEDGER_RETENTION_DAYS días por fecha de inicio. data-store/ledger/builds.json guarda los instantes de los
 * últimos builds que escribieron el registro (cadencia real de las actualizaciones).
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { LEARNING_VERSION_RE, type MatchFile, type OddsSnapshot, type StatProjection } from '../../src/types/data';
import { STORE_DIR } from '../config';
import type { MatchRecord, PlayerLine } from '../types';
import { settleDataOf } from '../analytics/settle';
import { extraSettleDataOf } from '../analytics/daily';
import type { BuildContext } from '../publish/context';
import { CARD_LINES, CORNER_LINES, FOUL_LINES, SHOT_LINES, SOT_LINES } from '../experiments/bench';
import { activeOverrides, overridesKey } from './overrides';

export const LEDGER_DIR = path.join(STORE_DIR, 'ledger');
/** se registran los partidos programados que empiezan en los próximos N días */
export const LEDGER_HORIZON_DAYS = 7;
/** registros con inicio anterior a ahora − N días se eliminan */
export const LEDGER_RETENTION_DAYS = 400;
/** un partido terminado a más de N horas del inicio congelado se anula («reprogramado») en vez de liquidarse */
export const LEDGER_RESCHEDULE_TOLERANCE_HOURS = 6;
/** un registro sin resultado N días después de su inicio se publica como anulado (no se persiste) */
export const LEDGER_VOID_AFTER_DAYS = 7;
/** desfase máximo entre la fecha del build y el reloj del sistema para escribir el registro (salvo allowClockSkew) */
export const LEDGER_CLOCK_TOLERANCE_MS = 15 * 60_000;
/** motivo de cierre de un registro reprogramado después de congelarse */
export const RESCHEDULED_REASON = 'reprogramado';
/** motivo de cierre de un registro cuya última actualización es del inicio real del partido o posterior */
export const LATE_RECORD_REASON = 'registrado después del inicio real';
/** líneas de goles registradas (más de) */
export const LEDGER_GOAL_LINES = [1.5, 2.5, 3.5] as const;
/** líneas de los totales de estadísticas: las del banco de pruebas (pipeline/experiments/bench.ts) */
export const LEDGER_STAT_LINES = {
  corners: CORNER_LINES,
  cards: CARD_LINES,
  fouls: FOUL_LINES,
  shots: SHOT_LINES,
  sot: SOT_LINES,
} as const;
export type LedgerStatKey = keyof typeof LEDGER_STAT_LINES;
export const LEDGER_STAT_KEYS = Object.keys(LEDGER_STAT_LINES) as LedgerStatKey[];
/** clave de la proyección publicada (StatProjection.key) de cada total */
const PROJECTION_KEY: Record<LedgerStatKey, StatProjection['key']> = {
  corners: 'corners',
  cards: 'cards',
  fouls: 'fouls',
  shots: 'shots',
  sot: 'shotsOnTarget',
};
export const BUILDS_FILE = 'builds.json';
/** builds recordados (≈ 3 semanas a uno por hora) */
export const MAX_BUILDS = 500;
const MONTH_FILE = /^(\d{4})-(\d{2})\.json$/;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

// ---------------------------------------------------------------------------
// Tipos
// ---------------------------------------------------------------------------

export interface LedgerPrediction {
  /** 1X2 publicado (prediction.p): [local, empate, visitante] */
  p: [number, number, number];
  /** goles esperados [local, visitante] */
  lambda: [number, number];
  /** P(más de la línea) de los goles totales, por línea ("1.5", "2.5", "3.5") */
  goals: Record<string, number>;
  /** P(ambos marcan) */
  btts: number;
  /** totales de estadísticas: esperado y P(más de la línea) en las líneas del banco */
  stats?: Partial<Record<LedgerStatKey, { exp: number; over: Record<string, number> }>>;
}

/** Foto de las cuotas decimales publicadas en ese momento. */
export interface LedgerMarket {
  provider: string;
  home?: number;
  draw?: number;
  away?: number;
  totalLine?: number;
  over?: number;
  under?: number;
  capturedAt?: string;
}

/** Resultado a 90'. */
export interface LedgerSettlement {
  /** instante del build que liquidó */
  at: string;
  hg: number;
  ag: number;
  /** hubo prórroga o penaltis: goles a 90' con los eventos; sin estadísticas */
  extraTime?: true;
  corners?: number;
  cards?: number;
  fouls?: number;
  shots?: number;
  sot?: number;
}

export interface LedgerRecord {
  matchId: string;
  compId: string;
  /** inicio del partido (ISO) cuando se registró por última vez */
  kickoff: string;
  home: string;
  away: string;
  firstRecordedAt: string;
  /** último build que actualizó la predicción */
  recordedAt: string;
  /** builds que la han escrito (1 = solo la primera vez) */
  updates: number;
  /** "<código>+<parámetros>" (modelVersionOf) del último build que la actualizó */
  modelVersion: string;
  pred: LedgerPrediction;
  market?: LedgerMarket;
  /**
   * anulado (nunca se liquida): congelado ANTES del inicio porque el partido dejó de estar programado (aplazado,
   * cancelado, empezó antes de la hora prevista) o reprogramado después de congelarse (RESCHEDULED_REASON)
   */
  closed?: { at: string; reason: string };
  result?: LedgerSettlement;
}

export interface LedgerMonthFile {
  version: 1;
  records: Record<string, LedgerRecord>;
}

export interface BuildsFile {
  version: 1;
  /** instantes ISO, cronológicos */
  builds: string[];
}

// ---------------------------------------------------------------------------
// Versión del modelo
// ---------------------------------------------------------------------------

/** Versión del código: commit corto de GITHUB_SHA o "local". */
export function codeVersion(env: Record<string, string | undefined> = process.env): string {
  const sha = (env.GITHUB_SHA ?? '').trim().toLowerCase();
  return /^[0-9a-f]{7,40}$/.test(sha) ? sha.slice(0, 7) : 'local';
}

/** Huella de las sobrescrituras de parámetros: "base" sin ninguna (valores del código), si no 8 hex de su sha256. */
export function paramsVersion(overrides: Readonly<Record<string, number>> = activeOverrides()): string {
  const key = overridesKey(overrides);
  return key ? createHash('sha256').update(key).digest('hex').slice(0, 8) : 'base';
}

export function modelVersionOf(env: Record<string, string | undefined> = process.env, overrides: Readonly<Record<string, number>> = activeOverrides()): string {
  return `${codeVersion(env)}+${paramsVersion(overrides)}`;
}

export function splitVersion(v: string): { code: string; params: string } {
  const i = v.indexOf('+');
  return i < 0 ? { code: v, params: 'base' } : { code: v.slice(0, i), params: v.slice(i + 1) };
}

// ---------------------------------------------------------------------------
// Registro a partir de la ficha publicada
// ---------------------------------------------------------------------------

const lineKey = (l: number) => String(l);
const r6 = (x: number) => Math.round(x * 1e6) / 1e6;
const isProb = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1;
const isOdds = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x > 1;

/** P(X > línea) de una distribución discreta (masa en 0..n), como el banco. */
function overOfDist(dist: readonly number[], line: number): number {
  let s = 0;
  for (let k = Math.floor(line) + 1; k < dist.length; k++) s += dist[k];
  return Math.min(1, Math.max(0, s));
}

/** P(más de la línea) de un mercado de goles publicado ("ou-2.5", selección «Más de 2.5»). */
function marketOver(file: MatchFile, id: string): number | undefined {
  const mk = file.markets?.find((m) => m.id === id);
  const sel = mk?.selections.find((s) => /^más de/i.test(s.label));
  return isProb(sel?.prob) ? sel!.prob : undefined;
}

/** P(goles totales > línea) de la matriz de marcadores (respaldo si falta el mercado). */
function matrixOver(matrix: number[][] | undefined, line: number): number | undefined {
  if (!Array.isArray(matrix) || !matrix.length) return undefined;
  let s = 0;
  let tot = 0;
  matrix.forEach((row, i) => row.forEach((p, j) => {
    if (!Number.isFinite(p)) return;
    tot += p;
    if (i + j > line) s += p;
  }));
  return tot > 0 ? Math.min(1, Math.max(0, s / tot)) : undefined;
}

/** Predicción que se registra: lo publicado en la ficha del partido. undefined si falta lo esencial (1X2, λ). */
export function predictionOf(file: MatchFile): LedgerPrediction | undefined {
  const p = file.match.prediction?.p ?? file.model?.ensemble;
  const lh = file.model?.lambdaHome ?? file.match.prediction?.xgHome;
  const la = file.model?.lambdaAway ?? file.match.prediction?.xgAway;
  if (!p || ![p.home, p.draw, p.away].every(isProb) || !(Number.isFinite(lh) && Number.isFinite(la))) return undefined;
  const goals: Record<string, number> = {};
  for (const l of LEDGER_GOAL_LINES) {
    const v = marketOver(file, `ou-${l}`) ?? (l === 2.5 && isProb(file.match.prediction?.over25) ? file.match.prediction!.over25 : undefined) ?? matrixOver(file.model?.scoreMatrix, l);
    if (v !== undefined) goals[lineKey(l)] = r6(v);
  }
  const bttsMk = file.markets?.find((m) => m.id === 'btts')?.selections.find((s) => /^s[ií]$/i.test(s.label))?.prob;
  const btts = isProb(file.match.prediction?.btts) ? file.match.prediction!.btts : isProb(bttsMk) ? bttsMk : undefined;
  if (btts === undefined || goals['2.5'] === undefined) return undefined;
  const out: LedgerPrediction = { p: [r6(p.home), r6(p.draw), r6(p.away)], lambda: [r6(lh!), r6(la!)], goals, btts: r6(btts) };
  const stats: NonNullable<LedgerPrediction['stats']> = {};
  for (const k of LEDGER_STAT_KEYS) {
    const proj = file.projections?.find((x) => x.key === PROJECTION_KEY[k]);
    if (!proj || !Number.isFinite(proj.total)) continue;
    const over: Record<string, number> = {};
    for (const l of LEDGER_STAT_LINES[k]) {
      const pub = proj.lines?.find((x) => Math.abs(x.line - l) < 1e-9)?.over;
      const v = isProb(pub) ? pub : Array.isArray(proj.totalDist) && proj.totalDist.length ? overOfDist(proj.totalDist, l) : undefined;
      if (v !== undefined) over[lineKey(l)] = r6(v);
    }
    if (Object.keys(over).length === LEDGER_STAT_LINES[k].length) stats[k] = { exp: r6(proj.total), over };
  }
  if (Object.keys(stats).length) out.stats = stats;
  return out;
}

/** Foto de las cuotas 1X2 / más-menos (solo precios válidos); undefined si no hay ninguno. */
export function marketOf(o: OddsSnapshot | undefined): LedgerMarket | undefined {
  if (!o) return undefined;
  const out: LedgerMarket = { provider: (o.provider || 'Casa de apuestas').slice(0, 60) };
  if (isOdds(o.home) && isOdds(o.draw) && isOdds(o.away)) {
    out.home = o.home;
    out.draw = o.draw;
    out.away = o.away;
  }
  if (typeof o.totalLine === 'number' && Number.isFinite(o.totalLine) && (isOdds(o.over) || isOdds(o.under))) {
    out.totalLine = o.totalLine;
    if (isOdds(o.over)) out.over = o.over;
    if (isOdds(o.under)) out.under = o.under;
  }
  if (out.home === undefined && out.totalLine === undefined) return undefined;
  if (o.capturedAt && Number.isFinite(Date.parse(o.capturedAt))) out.capturedAt = o.capturedAt;
  return out;
}

/** Mes (AAAA-MM, UTC) del inicio de un registro: archivo donde vive. */
export function monthOf(kickoff: string): string {
  return new Date(Date.parse(kickoff)).toISOString().slice(0, 7);
}

/** ¿Registro congelado en `nowMs`? (inicio alcanzado o cerrado antes del inicio) */
export function isFrozen(rec: Pick<LedgerRecord, 'kickoff' | 'closed'>, nowMs: number): boolean {
  return !!rec.closed || nowMs >= Date.parse(rec.kickoff);
}

export type ObserveOutcome = 'creado' | 'actualizado' | 'congelado' | 'fuera de plazo' | 'no programado' | 'sin predicción' | 'reloj atrás';

/**
 * Aplica la regla de congelación a la ficha publicada de un partido (en el mapa `records`, por id). Pura salvo el mapa.
 */
export function observe(records: Map<string, LedgerRecord>, file: MatchFile, now: Date, version: string): ObserveOutcome {
  const m = file.match;
  const nowMs = now.getTime();
  const kick = Date.parse(m.date);
  const prev = records.get(m.id);
  if (prev && isFrozen(prev, nowMs)) return 'congelado';
  if (prev && nowMs < Date.parse(prev.recordedAt)) return 'reloj atrás';
  if (m.status !== 'scheduled') return 'no programado';
  if (!Number.isFinite(kick) || nowMs >= kick || kick > nowMs + LEDGER_HORIZON_DAYS * DAY_MS) return 'fuera de plazo';
  const pred = predictionOf(file);
  if (!pred) return 'sin predicción';
  const at = now.toISOString();
  const rec: LedgerRecord = {
    matchId: m.id,
    compId: m.compId,
    kickoff: new Date(kick).toISOString(),
    home: (m.home?.name ?? '').slice(0, 100),
    away: (m.away?.name ?? '').slice(0, 100),
    firstRecordedAt: prev?.firstRecordedAt ?? at,
    recordedAt: at,
    updates: (prev?.updates ?? 0) + 1,
    modelVersion: version,
    pred,
  };
  const market = marketOf(m.odds);
  // cuotas capturadas después de `ahora` (build con fecha en el pasado) no se conocían todavía: no se anotan
  if (market && !(market.capturedAt && Date.parse(market.capturedAt) > nowMs)) rec.market = market;
  records.set(m.id, rec);
  return prev ? 'actualizado' : 'creado';
}

/** ¿El partido terminado empezó a más de LEDGER_RESCHEDULE_TOLERANCE_HOURS del inicio congelado del registro? */
export function isRescheduled(recordKickoff: string, matchDate: string): boolean {
  return !(Math.abs(Date.parse(matchDate) - Date.parse(recordKickoff)) <= LEDGER_RESCHEDULE_TOLERANCE_HOURS * HOUR_MS);
}

export type LedgerOutcome = 'liquidado' | 'pendiente' | 'anulado';

/**
 * Estado de un registro tal como se conocía en `nowMs` (un build con --now en el pasado no ve lo posterior):
 *  - anulado: cerrado (aplazado, cancelado, empezó antes de hora, reprogramado o registrado después del inicio real),
 *    también si un registro antiguo cerrado llegó a tener resultado; o sin resultado LEDGER_VOID_AFTER_DAYS días después del inicio (derivado);
 *  - liquidado: con resultado a 90' conocido;
 *  - pendiente: el resto (inicio futuro o de hace menos de LEDGER_VOID_AFTER_DAYS días).
 */
export function outcomeOf(r: Pick<LedgerRecord, 'kickoff' | 'closed' | 'result'>, nowMs: number): LedgerOutcome {
  const kick = Date.parse(r.kickoff);
  if (r.closed && Date.parse(r.closed.at) <= nowMs) return 'anulado';
  if (r.result && Date.parse(r.result.at) <= nowMs && kick <= nowMs) return 'liquidado';
  if (kick < nowMs - LEDGER_VOID_AFTER_DAYS * DAY_MS) return 'anulado';
  return 'pendiente';
}

/** Datos de liquidación a 90' de un partido terminado (undefined si aún no se puede liquidar). */
export function settlementOf(m: MatchRecord, linesByMatch: ReadonlyMap<string, PlayerLine[]>, now: Date): LedgerSettlement | undefined {
  const d = settleDataOf(m);
  if (!d) return undefined;
  const out: LedgerSettlement = { at: now.toISOString(), hg: d.hg, ag: d.ag };
  if (d.extraTime) {
    out.extraTime = true;
    return out;
  }
  if (d.corners !== undefined) out.corners = d.corners;
  if (d.cards !== undefined) out.cards = d.cards;
  const ed = extraSettleDataOf({ linesByMatch } as unknown as BuildContext, m, d);
  if (ed.fouls) out.fouls = ed.fouls.home + ed.fouls.away;
  if (ed.shots) out.shots = ed.shots.home + ed.shots.away;
  if (ed.shotsOnTarget) out.sot = ed.shotsOnTarget.home + ed.shotsOnTarget.away;
  return out;
}

const SETTLE_STATS = ['corners', 'cards', 'fouls', 'shots', 'sot'] as const;

/**
 * Cierra (antes del inicio) los registros cuyos partidos ya no están programados, anula los reprogramados después de
 * congelarse y los actualizados con el partido ya empezado (inicio real anterior al congelado), y liquida los
 * terminados. Un registro cerrado nunca se liquida. Devuelve cuántos se cerraron, se anularon al llegar el resultado
 * (`rescheduled`: reprogramados o registrados después del inicio real), se liquidaron y se completaron.
 */
export function closeAndSettle(
  records: Map<string, LedgerRecord>,
  matchById: ReadonlyMap<string, MatchRecord>,
  linesByMatch: ReadonlyMap<string, PlayerLine[]>,
  now: Date,
): { closed: number; rescheduled: number; settled: number; completed: number } {
  const nowMs = now.getTime();
  let closed = 0;
  let rescheduled = 0;
  let settled = 0;
  let completed = 0;
  for (const [id, rec] of records) {
    const m = matchById.get(id);
    if (!m) continue; // partido ausente del almacén (competición sin cargar): no se toca
    if (!isFrozen(rec, nowMs) && m.status !== 'scheduled' && nowMs >= Date.parse(rec.recordedAt)) {
      const reason = m.status === 'postponed' ? 'aplazado' : m.status === 'cancelled' ? 'cancelado' : 'empezó antes de la hora prevista';
      records.set(id, { ...rec, closed: { at: now.toISOString(), reason } });
      closed++;
    }
    const cur = records.get(id)!;
    // anulado (aplazado, cancelado, empezó antes de hora, reprogramado o registrado tarde): nunca se liquida ni se completa
    if (cur.closed) continue;
    if (m.status !== 'finished' || !isFrozen(cur, nowMs)) continue;
    if (isRescheduled(cur.kickoff, m.date)) {
      // se jugó en otra fecha: la predicción congelada no corresponde a ese partido
      if (!cur.result && nowMs >= Date.parse(cur.recordedAt)) {
        records.set(id, { ...cur, closed: { at: now.toISOString(), reason: RESCHEDULED_REASON } });
        rescheduled++;
      }
      continue;
    }
    // empezó ANTES del inicio congelado (dentro de la tolerancia) y el registro se actualizó con el partido ya en juego:
    // esa predicción no es previa al partido. Se anula aunque todavía no se pueda liquidar.
    if (!cur.result && Date.parse(cur.recordedAt) >= Date.parse(m.date)) {
      if (nowMs >= Date.parse(cur.recordedAt)) {
        records.set(id, { ...cur, closed: { at: now.toISOString(), reason: LATE_RECORD_REASON } });
        rescheduled++;
      }
      continue;
    }
    const s = settlementOf(m, linesByMatch, now);
    if (!s) continue;
    if (!cur.result) {
      records.set(id, { ...cur, result: s });
      settled++;
      continue;
    }
    // ya liquidado: solo se completan estadísticas que faltaban (nunca se sobrescribe nada)
    if (cur.result.extraTime || s.extraTime) continue;
    let add: Partial<LedgerSettlement> | undefined;
    for (const k of SETTLE_STATS) if (cur.result[k] === undefined && s[k] !== undefined) (add ??= {})[k] = s[k];
    if (add) {
      records.set(id, { ...cur, result: { ...cur.result, ...add } });
      completed++;
    }
  }
  return { closed, rescheduled, settled, completed };
}

/** Elimina los registros con inicio anterior a ahora − retención. */
export function prune(records: Map<string, LedgerRecord>, now: Date, retentionDays = LEDGER_RETENTION_DAYS): number {
  const limit = now.getTime() - retentionDays * DAY_MS;
  let n = 0;
  for (const [id, rec] of records) {
    if (Date.parse(rec.kickoff) < limit) {
      records.delete(id);
      n++;
    }
  }
  return n;
}

// ---------------------------------------------------------------------------
// Validación ligera de un registro leído del disco
// ---------------------------------------------------------------------------

const isoOk = (x: unknown): x is string => typeof x === 'string' && Number.isFinite(Date.parse(x));
const isObjLike = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const probRecord = (x: unknown): boolean => isObjLike(x) && Object.values(x).every(isProb);
const isCount = (x: unknown): boolean => Number.isInteger(x) && (x as number) >= 0;

/**
 * Problema de forma de un registro (undefined si es válido). Las mismas reglas que exige el validador de lo publicado
 * (p. ej. la versión «código+parámetros», LEARNING_VERSION_RE): un registro que pase aquí nunca bloquea la publicación.
 */
export function recordProblem(id: string, r: unknown): string | undefined {
  if (!isObjLike(r)) return 'no es un objeto';
  const x = r as Partial<LedgerRecord>;
  if (x.matchId !== id) return 'matchId no coincide con la clave';
  if (typeof x.compId !== 'string' || !x.compId) return 'compId ausente';
  if (!isoOk(x.kickoff) || !isoOk(x.firstRecordedAt) || !isoOk(x.recordedAt)) return 'fechas inválidas';
  if (Date.parse(x.recordedAt) >= Date.parse(x.kickoff)) return 'registrado después del inicio';
  if (Date.parse(x.firstRecordedAt) > Date.parse(x.recordedAt)) return 'primer registro posterior al último';
  if (!Number.isInteger(x.updates) || (x.updates as number) < 1) return 'updates inválido';
  if (typeof x.modelVersion !== 'string' || !LEARNING_VERSION_RE.test(x.modelVersion)) return 'modelVersion inválida (código+parámetros)';
  const p = x.pred;
  if (!p || !Array.isArray(p.p) || p.p.length !== 3 || !p.p.every(isProb)) return 'pred.p inválido';
  if (Math.abs(p.p[0] + p.p[1] + p.p[2] - 1) > 0.02) return 'pred.p no suma 1';
  if (!Array.isArray(p.lambda) || p.lambda.length !== 2 || !p.lambda.every((v) => Number.isFinite(v) && v >= 0)) return 'pred.lambda inválido';
  if (!probRecord(p.goals) || !isProb(p.btts)) return 'pred.goals/btts inválido';
  if (p.stats !== undefined) {
    if (!isObjLike(p.stats)) return 'pred.stats inválido';
    for (const v of Object.values(p.stats)) if (!isObjLike(v) || !Number.isFinite(v.exp) || !probRecord(v.over)) return 'pred.stats inválido';
  }
  if (x.market !== undefined && !isObjLike(x.market)) return 'market inválido';
  if (x.closed !== undefined && (!isObjLike(x.closed) || !isoOk(x.closed.at) || typeof x.closed.reason !== 'string')) return 'closed inválido';
  if (x.result !== undefined) {
    const s = x.result;
    if (!isObjLike(s) || !isoOk(s.at) || !isCount(s.hg) || !isCount(s.ag)) return 'result inválido';
    for (const k of SETTLE_STATS) if (s[k] !== undefined && !isCount(s[k])) return `result.${k} inválido`;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Disco
// ---------------------------------------------------------------------------

/** Escritura atómica (temporal + fsync + rename). */
function writeAtomic(file: string, body: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeSync(fd, body);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

/** Cuerpo de un mes: sus registros válidos (por inicio) y, detrás y sin tocar, las entradas inválidas que ya tenía. */
function serializeMonth(records: LedgerRecord[], invalid?: ReadonlyMap<string, unknown>): string {
  const sorted = [...records].sort((a, b) => Date.parse(a.kickoff) - Date.parse(b.kickoff) || a.matchId.localeCompare(b.matchId));
  const entries: [string, unknown][] = sorted.map((r) => [r.matchId, r]);
  const ids = new Set(sorted.map((r) => r.matchId));
  for (const [k, v] of [...(invalid ?? [])].sort(([a], [b]) => a.localeCompare(b))) if (!ids.has(k)) entries.push([k, v]);
  const file = { version: 1, records: Object.fromEntries(entries) } as LedgerMonthFile;
  return JSON.stringify(file);
}

export interface LedgerLoad {
  records: Map<string, LedgerRecord>;
  /** contenido leído de cada mes (para no reescribir lo que no cambia) */
  raw: Map<string, string>;
  /** meses ilegibles o con otra forma: nunca se escriben */
  unreadable: Set<string>;
  /**
   * entradas de meses legibles que no son registros válidos de ese mes (forma inválida, inicio de otro mes o id repetido
   * en otro mes), por mes y clave: se ignoran pero se conservan TAL CUAL al reescribir el mes
   */
  invalid: Map<string, Map<string, unknown>>;
  /** ids con alguna entrada inválida: la sesión no los crea ni los actualiza (no se sabe qué se congeló) */
  blocked: Set<string>;
  /** entradas inválidas (suma de `invalid`) */
  dropped: number;
  builds: string[];
  warnings: string[];
}

/** Lee todos los meses del registro. Nunca lanza. */
export function loadLedger(dir: string = LEDGER_DIR): LedgerLoad {
  const out: LedgerLoad = { records: new Map(), raw: new Map(), unreadable: new Set(), invalid: new Map(), blocked: new Set(), dropped: 0, builds: [], warnings: [] };
  let names: string[] = [];
  try {
    names = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  } catch (e) {
    out.warnings.push(`no se puede leer ${dir}: ${(e as Error).message}`);
    return out;
  }
  for (const f of names.sort()) {
    const mm = MONTH_FILE.exec(f);
    if (!mm) continue;
    const month = `${mm[1]}-${mm[2]}`;
    let body: string;
    let parsed: unknown;
    try {
      body = fs.readFileSync(path.join(dir, f), 'utf8');
      parsed = JSON.parse(body);
    } catch (e) {
      out.unreadable.add(month);
      out.warnings.push(`${f} ilegible (${(e as Error).message}): no se modifica y sus partidos no se registran`);
      continue;
    }
    const pf = parsed as Partial<LedgerMonthFile> | null;
    if (!pf || pf.version !== 1 || !pf.records || typeof pf.records !== 'object' || Array.isArray(pf.records)) {
      out.unreadable.add(month);
      out.warnings.push(`${f}: forma inesperada: no se modifica y sus partidos no se registran`);
      continue;
    }
    out.raw.set(month, body);
    const bad: string[] = [];
    for (const [id, r] of Object.entries(pf.records)) {
      const problem = recordProblem(id, r) ?? (monthOf((r as LedgerRecord).kickoff) !== month ? 'inicio de otro mes' : out.records.has(id) ? 'id repetido en otro mes' : undefined);
      if (problem) {
        (out.invalid.get(month) ?? out.invalid.set(month, new Map()).get(month)!).set(id, r);
        out.blocked.add(id);
        out.dropped++;
        if (bad.length < 3) bad.push(`${id}: ${problem}`);
        continue;
      }
      out.records.set(id, r as LedgerRecord);
    }
    const nBad = out.invalid.get(month)?.size ?? 0;
    if (nBad) out.warnings.push(`${f}: ${nBad} ${nBad === 1 ? 'entrada inválida se ignora' : 'entradas inválidas se ignoran'} y se conserva${nBad === 1 ? '' : 'n'} sin tocar (${bad.join('; ')})`);
  }
  out.builds = readBuilds(dir);
  return out;
}

export function readBuilds(dir: string = LEDGER_DIR): string[] {
  try {
    const f = path.join(dir, BUILDS_FILE);
    if (!fs.existsSync(f)) return [];
    const raw = JSON.parse(fs.readFileSync(f, 'utf8')) as Partial<BuildsFile>;
    return Array.isArray(raw?.builds) ? raw.builds.filter(isoOk).sort((a, b) => Date.parse(a) - Date.parse(b)) : [];
  } catch {
    return [];
  }
}

/** Builds recordados tras añadir `now` (cronológicos, sin duplicados, últimos MAX_BUILDS y de los últimos 30 días). */
export function nextBuilds(builds: readonly string[], now: Date): string[] {
  const at = now.toISOString();
  const all = [...new Set([...builds, at])].sort((a, b) => Date.parse(a) - Date.parse(b));
  return all.filter((b) => Date.parse(b) >= now.getTime() - 30 * DAY_MS && Date.parse(b) <= now.getTime()).slice(-MAX_BUILDS);
}

export interface PersistReport {
  written: string[];
  removed: string[];
  skipped: string[];
  bytes: number;
}

/**
 * Escribe los meses que han cambiado (conservando sus entradas inválidas tal cual) y elimina los que se han quedado sin
 * ningún registro ni entrada (retención). Nunca toca un mes ilegible.
 */
export function persistLedger(dir: string, load: LedgerLoad, records: Map<string, LedgerRecord>, builds: string[]): PersistReport {
  const rep: PersistReport = { written: [], removed: [], skipped: [], bytes: 0 };
  const byMonth = new Map<string, LedgerRecord[]>();
  for (const r of records.values()) {
    const k = monthOf(r.kickoff);
    (byMonth.get(k) ?? byMonth.set(k, []).get(k)!).push(r);
  }
  const months = new Set([...byMonth.keys(), ...load.raw.keys()]);
  for (const month of [...months].sort()) {
    const file = path.join(dir, `${month}.json`);
    if (load.unreadable.has(month)) {
      rep.skipped.push(month);
      continue;
    }
    const list = byMonth.get(month) ?? [];
    const invalid = load.invalid.get(month);
    if (!list.length && !invalid?.size) {
      if (load.raw.has(month)) {
        fs.rmSync(file, { force: true });
        rep.removed.push(month);
      }
      continue;
    }
    const body = serializeMonth(list, invalid);
    rep.bytes += Buffer.byteLength(body);
    if (load.raw.get(month) === body) continue;
    writeAtomic(file, body);
    rep.written.push(month);
  }
  writeAtomic(path.join(dir, BUILDS_FILE), `${JSON.stringify({ version: 1, builds } satisfies BuildsFile)}\n`);
  return rep;
}

// ---------------------------------------------------------------------------
// Sesión del build
// ---------------------------------------------------------------------------

export interface LedgerSessionOptions {
  dir: string;
  /** false: solo lectura (variantes, --only, --fast, tests) */
  write: boolean;
  log?: (m: string) => void;
  /** reloj del sistema (ms) al empezar el build; por defecto Date.now() (los tests lo fijan) */
  wallNow?: number;
  /**
   * escribir aunque la fecha del build esté a más de LEDGER_CLOCK_TOLERANCE_MS del reloj del sistema: solo para un
   * registro aparte (--ledger-dir) o tests. Sin esto, ese build solo lee el registro.
   */
  allowClockSkew?: boolean;
}

export interface LedgerSummary {
  created: number;
  updated: number;
  frozen: number;
  closed: number;
  /** anulados al llegar el resultado: el partido se jugó en otra fecha (reprogramado tras congelarse) o el registro se
   *  actualizó con el partido ya empezado (inicio real anterior al congelado) */
  rescheduled: number;
  settled: number;
  completed: number;
  pruned: number;
  records: number;
  /** escritura deshabilitada o bloqueada (motivo) */
  readOnly?: string;
}

/** Registro en vivo durante un build: observar fichas → cerrar/liquidar → (tras publicar) persistir. */
export class LedgerSession {
  readonly dir: string;
  readonly now: Date;
  readonly version: string;
  readonly records: Map<string, LedgerRecord>;
  readonly builds: string[];
  private readonly load: LedgerLoad;
  private readonly log: (m: string) => void;
  private readonly readOnlyReason?: string;
  private readonly counts = { created: 0, updated: 0, frozen: 0, closed: 0, rescheduled: 0, settled: 0, completed: 0, pruned: 0 };

  constructor(opts: LedgerSessionOptions, now: Date, version: string = modelVersionOf()) {
    this.dir = opts.dir;
    this.now = now;
    this.version = version;
    this.log = opts.log ?? (() => {});
    this.load = loadLedger(opts.dir);
    for (const w of this.load.warnings) this.log(`  aviso registro en vivo: ${w}`);
    this.records = new Map(this.load.records);
    const nowMs = now.getTime();
    const wall = opts.wallNow ?? Date.now();
    const iso = (t: number) => new Date(t).toISOString();
    // marcas posteriores al reloj del sistema (un build anterior con una fecha futura) no cuentan para decidir si se
    // puede escribir; los builds futuros desaparecen de builds.json en la siguiente escritura
    const limit = (opts.allowClockSkew ? Math.max(nowMs, wall) : wall) + LEDGER_CLOCK_TOLERANCE_MS;
    const builds = this.load.builds.filter((b) => Date.parse(b) <= limit);
    if (builds.length < this.load.builds.length) this.log(`  aviso registro en vivo: ${this.load.builds.length - builds.length} builds de builds.json con fecha posterior al reloj del sistema se ignoran`);
    let lastRecorded = -Infinity;
    let future = 0;
    for (const r of this.records.values()) {
      const t = Date.parse(r.recordedAt);
      if (t > limit) future++;
      else lastRecorded = Math.max(lastRecorded, t);
    }
    if (future) this.log(`  aviso registro en vivo: ${future} registros anotados con fecha posterior al reloj del sistema (no se modifican hasta su inicio)`);
    const lastBuild = builds.length ? Date.parse(builds[builds.length - 1]) : -Infinity;
    const last = Math.max(lastBuild, lastRecorded);
    if (!opts.write) this.readOnlyReason = 'solo lectura';
    else if (!opts.allowClockSkew && Math.abs(nowMs - wall) > LEDGER_CLOCK_TOLERANCE_MS) {
      this.readOnlyReason = `fecha del build (${now.toISOString()}) lejos del reloj del sistema (${iso(wall)}): el registro no se modifica (para escribir uno aparte, --ledger-dir)`;
    } else if (nowMs < last) {
      this.readOnlyReason = `fecha del build (${now.toISOString()}) anterior al último build registrado (${iso(last)}): el registro no se modifica`;
    }
    this.builds = this.readOnlyReason ? builds : nextBuilds(builds, now);
  }

  get writable(): boolean {
    return !this.readOnlyReason;
  }

  /** Ficha publicada de un partido. */
  observe(file: MatchFile): void {
    if (!this.writable) return;
    // un id con alguna entrada inválida conservada en el registro no se toca (no se sabe qué quedó congelado)
    if (this.load.blocked.has(file.match.id)) return;
    const month = Number.isFinite(Date.parse(file.match.date)) ? monthOf(file.match.date) : '';
    if (this.load.unreadable.has(month)) return;
    const prevMonth = this.records.get(file.match.id);
    if (prevMonth && this.load.unreadable.has(monthOf(prevMonth.kickoff))) return;
    const r = observe(this.records, file, this.now, this.version);
    if (r === 'creado') this.counts.created++;
    else if (r === 'actualizado') this.counts.updated++;
    else if (r === 'congelado') this.counts.frozen++;
  }

  /** Cierra/anula/liquida con el almacén y aplica la retención. */
  finish(ctx: Pick<BuildContext, 'matchById' | 'linesByMatch'>): void {
    if (!this.writable) return;
    const s = closeAndSettle(this.records, ctx.matchById, ctx.linesByMatch, this.now);
    this.counts.closed += s.closed;
    this.counts.rescheduled += s.rescheduled;
    this.counts.settled += s.settled;
    this.counts.completed += s.completed;
    this.counts.pruned += prune(this.records, this.now);
  }

  summary(): LedgerSummary {
    const out: LedgerSummary = { ...this.counts, records: this.records.size };
    if (this.readOnlyReason) out.readOnly = this.readOnlyReason;
    return out;
  }

  /** Escribe el registro (solo si es escribible). */
  persist(): PersistReport | undefined {
    if (!this.writable) return undefined;
    return persistLedger(this.dir, this.load, this.records, this.builds);
  }
}

/** Línea de resumen para el log del build. */
export function ledgerSummaryLine(s: LedgerSummary): string {
  const base = `${s.records} registros · ${s.created} nuevos, ${s.updated} actualizados, ${s.frozen} congelados, ${s.closed} cerrados, ${s.settled} liquidados${s.rescheduled ? `, ${s.rescheduled} anulados al llegar el resultado (reprogramados o registrados después del inicio real)` : ''}${s.completed ? `, ${s.completed} completados` : ''}${s.pruned ? `, ${s.pruned} eliminados por antigüedad` : ''}`;
  return s.readOnly ? `${base} (${s.readOnly})` : base;
}
