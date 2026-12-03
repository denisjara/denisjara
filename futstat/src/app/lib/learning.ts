/**
 * Utilidades puras de la página «Aprendizaje» (learning.json): agregados de semanas del registro en vivo, frase de
 * estado, textos de la evidencia de cada prueba campeón/aspirante y ritmo de actualizaciones.
 * Sin React: se prueban en tests/app/learning-ui.test.ts.
 */
import type { LearningChallenger, LearningFile, LearningLive, LearningParam, LearningRound, LearningScores, LearningTrend, LearningUpdates, LearningWeek } from '../../types/data';
import { DASH, dayKey, fromDayKey, int, num, pct, plural, shortDate, time } from './format';
import { localizeDecimals } from './picks';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

// ---------------------------------------------------------------------------
// Días de calendario
// ---------------------------------------------------------------------------

const DAY_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Un día de calendario «YYYY-MM-DD» (lunes de una semana ISO, día de un partido) como «lun 30 nov», el MISMO día en
 * cualquier zona horaria: se lee como medianoche local (fromDayKey), nunca como medianoche UTC (que al oeste de UTC
 * se mostraría como el día anterior). Los instantes ISO completos siguen con shortDate.
 */
export function dayText(key: string | undefined): string {
  return key && DAY_KEY_RE.test(key) ? shortDate(fromDayKey(key)) : DASH;
}

/** Instante (ms) de la medianoche local de un día «YYYY-MM-DD» (eje X de los gráficos semanales); NaN si no es válido. */
export function dayKeyTime(key: string): number {
  return DAY_KEY_RE.test(key) ? fromDayKey(key).getTime() : NaN;
}

/** «Última semana» / «Últimas 4 semanas». */
export const lastWeeksText = (n: number) => (n === 1 ? 'Última semana' : `Últimas ${int(n)} semanas`);

/** Menos partidos que esto en una semana: cifra poco fiable (el gráfico la atenúa y no fija su escala). */
export const MIN_WEEK_N = 30;

/** Semana poco fiable: aún en curso o con menos de MIN_WEEK_N partidos. */
export const isFaintWeek = (w: Pick<LearningWeek, 'n' | 'partial'>) => w.partial === true || w.n < MIN_WEEK_N;

/** Nota corta de una semana poco fiable: «en curso» / «pocos partidos» (o undefined). */
export function weekNote(w: Pick<LearningWeek, 'n' | 'partial'>): string | undefined {
  if (w.partial) return 'en curso';
  if (w.n < MIN_WEEK_N) return 'pocos partidos';
  return undefined;
}

/** Cabecera del backtest: «Últimas 26 semanas (desde el lun 8 jun)», nunca «la temporada». */
export function weeksSpanText(weeks: readonly LearningWeek[]): string {
  if (!weeks.length) return '';
  const first = [...weeks].sort((a, b) => a.from.localeCompare(b.from))[0];
  return `${lastWeeksText(weeks.length)} (desde el ${dayText(first.from)})`;
}

/** Texto de los recuentos del registro: «12 liquidadas · 30 pendientes · 2 anuladas» (las anuladas solo si las hay). */
export function liveCountsText(live: Pick<LearningLive, 'settled' | 'pending' | 'voided'>): string {
  const parts = [plural(live.settled, 'liquidada', 'liquidadas'), plural(live.pending, 'pendiente', 'pendientes')];
  if (live.voided > 0) parts.push(plural(live.voided, 'anulada', 'anuladas'));
  return parts.join(' · ');
}

/** Qué es una predicción anulada, en una línea. */
export const VOIDED_NOTE =
  'Anuladas: partido aplazado, cancelado o jugado en otra fecha u hora, predicción actualizada con el partido ya empezado, o sin resultado 7 días después. No cuentan en ninguna métrica.';

// ---------------------------------------------------------------------------
// Agregados de semanas
// ---------------------------------------------------------------------------

/** Puntuaciones agregadas de varias semanas (media ponderada por n; el mercado, por su propio n emparejado). */
export interface PooledScores {
  n: number;
  weeks: number;
  from?: string;
  to?: string;
  accuracy: number;
  rps: number;
  /** undefined si alguna semana no trae Brier */
  brier?: number;
  market?: { n: number; accuracy: number; rps: number; modelAccuracy: number; modelRps: number };
}

const wmean = <T>(xs: T[], w: (x: T) => number, v: (x: T) => number | undefined): number | undefined => {
  let sw = 0;
  let s = 0;
  for (const x of xs) {
    const val = v(x);
    const ww = w(x);
    if (!(ww > 0)) continue;
    if (val === undefined || !Number.isFinite(val)) return undefined;
    sw += ww;
    s += ww * val;
  }
  return sw > 0 ? s / sw : undefined;
};

/**
 * Pista del acierto 1X2 de unos totales: modelo y mercado en los MISMOS partidos con cuota («mod. 50,0 % · merc. 50,0 %
 * (2 p.)»), como la del RPS. Nunca el modelo en todos sus partidos frente al mercado en un subconjunto (la cifra grande
 * ya es la del modelo en todos). Sin partidos con cuota: «sin cuotas».
 */
export function accuracyHint(t: Pick<LearningScores, 'market'>): string {
  const mk = t.market;
  return mk && mk.n > 0 ? `mod. ${pct(mk.modelAccuracy, 1)} · merc. ${pct(mk.accuracy, 1)} (${int(mk.n)} p.)` : 'sin cuotas';
}

/** Agrega semanas (cualquier orden). Sin partidos → undefined. */
export function poolWeeks(weeks: readonly LearningWeek[]): PooledScores | undefined {
  const ws = weeks.filter((w) => w.n > 0);
  const n = ws.reduce((s, w) => s + w.n, 0);
  if (!n) return undefined;
  const sorted = [...ws].sort((a, b) => a.from.localeCompare(b.from));
  const out: PooledScores = {
    n,
    weeks: ws.length,
    from: sorted[0]?.from,
    to: sorted[sorted.length - 1]?.to,
    accuracy: wmean(ws, (w) => w.n, (w) => w.accuracy) ?? 0,
    rps: wmean(ws, (w) => w.n, (w) => w.rps) ?? 0,
    brier: wmean(ws, (w) => w.n, (w) => w.brier),
  };
  const mk = ws.filter((w) => w.market && w.market.n > 0);
  const mn = mk.reduce((s, w) => s + (w.market?.n ?? 0), 0);
  if (mn > 0) {
    const g = (k: 'accuracy' | 'rps' | 'modelAccuracy' | 'modelRps') => wmean(mk, (w) => w.market!.n, (w) => w.market![k]) ?? 0;
    out.market = { n: mn, accuracy: g('accuracy'), rps: g('rps'), modelAccuracy: g('modelAccuracy'), modelRps: g('modelRps') };
  }
  return out;
}

/** Las `k` semanas más recientes (por fecha de inicio). */
export function latestWeeks(weeks: readonly LearningWeek[], k: number): LearningWeek[] {
  return [...weeks].sort((a, b) => b.from.localeCompare(a.from)).slice(0, k);
}

/** Semanas en orden cronológico (para los gráficos). */
export const chronological = (weeks: readonly LearningWeek[]) => [...weeks].sort((a, b) => a.from.localeCompare(b.from));

// ---------------------------------------------------------------------------
// Tendencia y frase de estado
// ---------------------------------------------------------------------------

export const TREND_WORD: Record<LearningTrend['verdict'], string> = {
  mejora: 'mejora',
  empeora: 'empeora',
  'sin cambio claro': 'sin cambio claro',
  'sin datos': 'aún sin datos suficientes',
};

/** Tendencia principal: RPS del modelo (la de «vs mercado» es complementaria). */
export const mainTrend = (f: LearningFile) => f.live.trend.find((t) => t.metric === 'rps') ?? f.live.trend[0];

/** Frase corta del veredicto de una tendencia («mejora frente a las 4 semanas anteriores (RPS 0,198 vs 0,205)»). */
export function trendPhrase(t: LearningTrend | undefined): string {
  // la tendencia compara ventanas móviles de 28 días (pipeline/learning/track.ts), no las semanas del titular: se nombra
  // su ventana real para no depender de cuántas semanas acaba de enumerar la frase
  if (!t || t.verdict === 'sin datos') return 'aún no hay partidos suficientes para comparar los últimos 28 días con los 28 anteriores';
  const vals = `RPS ${num(t.recent.value, 3)} frente a ${num(t.previous.value, 3)}`;
  if (t.metric === 'rpsVsMarket') {
    const vs = `${num(t.recent.value, 3)} frente a ${num(t.previous.value, 3)}`;
    if (t.verdict === 'mejora') return `frente al mercado mejora respecto a las 4 semanas anteriores (diferencia de RPS ${vs})`;
    if (t.verdict === 'empeora') return `frente al mercado empeora respecto a las 4 semanas anteriores (diferencia de RPS ${vs})`;
    return `frente al mercado, sin cambio claro respecto a las 4 semanas anteriores (${vs}; el intervalo incluye 0)`;
  }
  // el RPS solo también sube o baja con la dificultad de las jornadas (más sorpresas = más error para todos)
  const luck = 'también depende de cuántas sorpresas hubo; la comparación con el mercado lo corrige';
  if (t.verdict === 'mejora') return `mejora frente a las 4 semanas anteriores (${vals}; menos es mejor; ${luck})`;
  if (t.verdict === 'empeora') return `empeora frente a las 4 semanas anteriores (${vals}; menos es mejor; ${luck})`;
  return `igual que las 4 semanas anteriores: sin cambio claro (${vals}; el intervalo incluye 0)`;
}

/** Pista de «Guardadas»: «aún sin registros» solo sin registros; la fecha, solo si el inicio publicado es válido. */
export const storedHint = (live: Pick<LearningLive, 'records' | 'since'>): string =>
  !(live.records > 0) ? 'aún sin registros' : live.since ? `antes del partido, desde el ${shortDate(live.since)}` : 'antes del partido';

/**
 * Registro sin partidos liquidados: cuántas esperan su resultado. Con 0 pendientes (p. ej. solo anuladas) no dice
 * «Hay 0 predicciones…»: dice que ninguna espera, cuenta las anuladas y las explica (como learningHeadline).
 */
export function liveWaitingText(live: Pick<LearningLive, 'pending' | 'voided' | 'since'>): string {
  const since = live.since ? ` (el registro empezó el ${shortDate(live.since)})` : '';
  const note = live.voided > 0 ? ` ${VOIDED_NOTE}` : '';
  if (live.pending > 0) {
    return `Hay ${plural(live.pending, 'predicción guardada', 'predicciones guardadas')} antes del partido esperando su resultado${since}. Se congelan al empezar cada partido y se puntúan cuando llega el resultado: las primeras cifras aparecerán aquí en cuanto terminen.${note}`;
  }
  const voided = live.voided > 0 ? `: ${plural(live.voided, 'anulada', 'anuladas')}, que no ${live.voided === 1 ? 'cuenta' : 'cuentan'}` : '';
  return `Ninguna predicción guardada espera su resultado${voided}${since}. Las próximas actualizaciones guardarán las de los partidos siguientes, y las primeras cifras aparecerán aquí cuando terminen.${note}`;
}

export interface LearningHeadline {
  /** hay partidos liquidados en el registro en vivo */
  hasLive: boolean;
  /** la frase honesta del estado actual */
  sentence: string;
  /** agregado de las últimas 4 semanas (si hay) */
  recent?: PooledScores;
}

/** La frase honesta del estado actual (registro en vivo; sin datos, lo dice). */
export function learningHeadline(f: LearningFile): LearningHeadline {
  const live = f.live;
  const recent = poolWeeks(latestWeeks(live.weeks, 4));
  if (!live.settled || !recent) {
    // live.since es un instante ISO (no un día de calendario): shortDate
    const since = live.since ? ` el ${shortDate(live.since)}` : '';
    // las anuladas nunca cuentan como pendientes (ni como liquidadas)
    const voided = live.voided > 0 ? ` (${plural(live.voided, 'anulada', 'anuladas')}, que no ${live.voided === 1 ? 'cuenta' : 'cuentan'})` : '';
    const rec = live.pending
      ? `${plural(live.pending, 'predicción guardada', 'predicciones guardadas')} antes del partido ${live.pending === 1 ? 'espera' : 'esperan'} su resultado${voided}`
      : live.records
        ? `ninguna predicción espera su resultado${voided}`
        : 'aún no hay predicciones guardadas';
    return {
      hasLive: false,
      sentence: `El registro en vivo empezó${since}: ${rec}. Todavía no hay partidos liquidados, así que no se puede decir si el modelo mejora; mientras tanto, el backtest reconstruido se muestra aparte.`,
    };
  }
  // la semana en curso entra con sus partidos ya jugados, y se dice
  const partial = latestWeeks(live.weeks, 4).some((w) => w.partial && w.n > 0);
  const span = [`desde el ${dayText(recent.from)}`, plural(recent.n, 'partido')];
  if (partial) span.push(recent.weeks === 1 ? 'en curso' : 'la actual en curso');
  const parts: string[] = [`${lastWeeksText(recent.weeks)} (${span.join(', ')}): acierto 1X2 ${pct(recent.accuracy, 1)}`];
  if (recent.market) {
    const onMarket = recent.market.n === 1 ? 'en el único con cuota' : `en los ${int(recent.market.n)} con cuota`;
    parts[0] += ` (${onMarket}: modelo ${pct(recent.market.modelAccuracy, 1)}, mercado ${pct(recent.market.accuracy, 1)})`;
  }
  if (recent.brier !== undefined) parts.push(`Brier ${num(recent.brier, 3)}`);
  const main = mainTrend(f);
  parts.push(trendPhrase(main));
  // la tendencia frente al mercado (corrige la dificultad de cada semana) se añade cuando tiene veredicto
  const vsMarket = f.live.trend.find((t) => t.metric === 'rpsVsMarket');
  if (vsMarket && vsMarket !== main && vsMarket.verdict !== 'sin datos') parts.push(trendPhrase(vsMarket));
  return { hasLive: true, recent, sentence: `${parts.join(' · ')}.` };
}

// ---------------------------------------------------------------------------
// Pruebas campeón / aspirante
// ---------------------------------------------------------------------------

/** Etiquetas de las métricas del banco de pruebas (los ficheros antiguos o de prueba traen la clave). */
const METRIC_KEY_LABEL: Record<string, string> = {
  rps: '1X2',
  logLoss: '1X2 (log-loss)',
  brier: '1X2',
  ouBrier: 'goles más/menos 2,5',
  bttsBrier: 'ambos marcan',
  deviance: 'goles',
  teamGoals: 'goles por equipo',
  corners: 'córners',
  teamCorners: 'córners por equipo',
  cards: 'tarjetas',
  teamCards: 'tarjetas por equipo',
  fouls: 'faltas',
  shots: 'tiros',
  sot: 'tiros a puerta',
  pScorer: 'goleador',
  pSot1: 'jugador con 1+ tiro a puerta',
  pShots2: 'jugador con 2+ tiros',
  pCard: 'jugador amonestado',
};

/** Una métrica del banco en español llano: «Tarjetas equipo Brier» → «tarjetas por equipo». */
function metricPlain(raw: string): string {
  const s = raw.trim();
  if (METRIC_KEY_LABEL[s]) return METRIC_KEY_LABEL[s];
  let t = s
    .replace(/^1X2 RPS$/i, '1X2')
    .replace(/\s+(Brier|RPS|log-loss|deviance)(\s*\(.*\))?$/i, '')
    .replace(/^>=\s*(\d+)\s+tiros?\s+a puerta$/i, 'jugador con $1+ tiro a puerta')
    .replace(/^>=\s*(\d+)\s+tiros$/i, 'jugador con $1+ tiros')
    .replace(/^Tarjeta$/i, 'jugador amonestado')
    .replace(/\s+equipo$/i, ' por equipo')
    // «Más/menos 2,5» → «goles más/menos 2,5» (como METRIC_KEY_LABEL.ouBrier)
    .replace(/^Más\/menos\s+(\d)/i, 'goles más/menos $1');
  if (/^[A-ZÁÉÍÓÚ][a-záéíóúñ]/.test(t)) t = t[0].toLowerCase() + t.slice(1);
  return localizeDecimals(t.replace(/>=\s*/g, '≥ '));
}

const joinY = (xs: string[]) => (xs.length <= 1 ? xs[0] ?? '' : `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`);

/** Segmento del banco en llano: «Árbitro >= 5 previos» → «solo partidos con un árbitro de 5 o más partidos previos». */
function segmentPlain(seg: string): string {
  const m = /^Árbitro\s*>=\s*(\d+)\s*previos$/i.exec(seg.trim());
  if (m) return `solo partidos con un árbitro de ${m[1]} o más partidos previos`;
  return `solo en el segmento «${localizeDecimals(seg.trim().replace(/>=\s*/g, '≥ '))}»`;
}

/**
 * «Córners Brier + Tarjetas Brier» → «córners y tarjetas»; «rps + ouBrier» → «1X2 y goles más/menos 2,5»;
 * «Tarjetas Brier + Tarjetas equipo Brier · segmento Árbitro >= 5 previos» → «tarjetas y tarjetas por equipo (solo partidos con…)».
 */
export function targetPlain(target: string): string {
  const [metrics, seg] = target.split(/\s*·\s*segmento\s+/);
  const items = [...new Set(metrics.split('+').map((s) => s.trim()).filter(Boolean).map(metricPlain))];
  const base = items.length ? joinY(items) : 'sus métricas objetivo';
  return seg ? `${base} (${segmentPlain(seg)})` : base;
}

/** Métricas que empeoraron, agrupadas por ventana: «goleador en las semanas de selección; … en la última semana». */
export function worsePlain(worse: readonly string[]): string {
  const by: Record<'sel' | 'fresh' | 'other', string[]> = { sel: [], fresh: [], other: [] };
  for (const w of worse) {
    const m = /^(.*?)\s*\((selección|fresca)\)\s*$/i.exec(w);
    const k = m ? (m[2].toLowerCase() === 'fresca' ? 'fresh' : 'sel') : 'other';
    const v = metricPlain(m ? m[1] : w);
    if (!by[k].includes(v)) by[k].push(v);
  }
  const parts: string[] = [];
  if (by.sel.length) parts.push(`${joinY(by.sel)} en las semanas de selección`);
  if (by.fresh.length) parts.push(`${joinY(by.fresh)} en la última semana`);
  if (by.other.length) parts.push(joinY(by.other));
  return parts.join('; ');
}

/** Semanas (redondeadas) de una ventana ISO from–to. */
export function windowWeeks(from: string, to: string): number | undefined {
  const a = Date.parse(from);
  const b = Date.parse(to);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return undefined;
  return Math.max(1, Math.round((b - a) / (7 * DAY_MS)));
}

/** Diferencia de error en milésimas, con signo («−0,41», «+0,05»). */
export function milli(delta: number): string {
  const v = delta * 1000;
  const s = num(Math.abs(v), Math.abs(v) < 0.01 ? 3 : 2);
  return `${v < 0 ? '−' : v > 0 ? '+' : ''}${s}`;
}

/** Magnitud en milésimas, sin signo («0,41»). */
const milliAbs = (delta: number) => milli(Math.abs(delta)).replace(/^[+−]/, '');

/** Intervalo en milésimas: «entre −0,62 y −0,19». */
const ciMilli = (lo: number, hi: number) => `entre ${milli(lo)} y ${milli(hi)}`;

export type EvidenceKind = 'adoptado' | 'empeora' | 'ruido' | 'comparaciones' | 'no-confirma' | 'efecto-lateral' | 'superado' | 'sin-datos';

/**
 * Cuánto cambió el error, con la magnitud ANTES del objetivo («Bajó 0,41 milésimas el error de …»): así nunca quedan dos
 * números seguidos cuando el objetivo acaba en cifra («… goles más/menos 2,5 0,41 milésimas»).
 */
function moved(delta: number): string {
  if (delta < 0) return `Bajó ${milliAbs(delta)} milésimas`;
  if (delta > 0) return `Subió ${milliAbs(delta)} milésimas`;
  return 'No cambió';
}

/** Motivos del pipeline (pipeline/learning/autotune.ts → decide, pickBest) que la evidencia publicada no distingue. */
const MULTIPLE_RE = /corrección por probar varios|comparaciones múltiples|bonferroni/i;
const ADJ_LIMIT_RE = /límite alto es (-?\d+(?:[.,]\d+)?)/i;
const BEATEN_RE = /también pasa la regla|otro vecino|un cambio por ronda/i;

/** Motivo técnico del pipeline como inciso legible (decimales con coma, sin punto final). */
const reasonClause = (reason: string) => localizeDecimals(reason.trim()).replace(/[.\s]+$/, '');

/**
 * Evidencia de una prueba en español llano (qué pasó y por qué se decidió así), en el orden de la regla: sin datos,
 * intervalo del 95 % (peor solo si el intervalo queda entero por encima de 0; si incluye el 0, «sin diferencia clara»),
 * corrección por probar varios aspirantes a la vez (enmienda 1), ventana fresca, efectos laterales y, si pasó todo, la
 * regla de un solo cambio por ronda (enmienda 2; antes, uno por parámetro). Con `round.tested` se nombra el aspirante
 * que se adoptó en su lugar.
 */
export function challengerEvidence(
  ch: LearningChallenger,
  round?: Pick<LearningRound, 'windows'> & { tested?: readonly LearningChallenger[] },
): { kind: EvidenceKind; text: string } {
  const sel = ch.select;
  const fr = ch.fresh;
  const target = targetPlain(ch.target);
  const wk = round ? windowWeeks(round.windows.select.from, round.windows.select.to) : undefined;
  const inSel = wk ? `en ${plural(wk, 'semana')} con ${plural(sel.n, 'partido')}` : `en la selección, con ${plural(sel.n, 'partido')}`;

  if (ch.decision === 'sin datos' || sel.delta === undefined) {
    return {
      kind: 'sin-datos',
      text: `No había partidos suficientes con datos de ${target} para decidir: ${int(sel.n)} en la selección y ${int(fr.n)} en la última semana. No se cambia nada hasta que los haya.`,
    };
  }
  const hasCi = sel.ciLow !== undefined && sel.ciHigh !== undefined;
  const ci = hasCi ? ` (intervalo del 95 % ${ciMilli(sel.ciLow!, sel.ciHigh!)})` : '';
  const what = `${moved(sel.delta)} el error de ${target} ${inSel}${ci}`;

  if (ch.decision === 'adoptado') {
    let conf = '';
    if (fr.delta !== undefined) {
      const games = plural(fr.n, 'partido');
      conf =
        fr.delta < 0
          ? ` y en la última semana también bajó (${milliAbs(fr.delta)} milésimas con ${games})`
          : fr.delta === 0
            ? ` y en la última semana no subió (${games})`
            : ` y en la última semana subió ${milliAbs(fr.delta)} milésimas (${games})`;
    }
    return { kind: 'adoptado', text: `${what}${conf}. Sin efectos negativos significativos: se adopta.` };
  }

  // rechazado: el primer motivo que aplica según la regla
  if (!hasCi) return { kind: 'ruido', text: `${what}, sin intervalo de confianza publicado: no consta una mejora significativa. No se cambia.` };
  if (sel.ciHigh! >= 0) {
    // «peor» solo con el intervalo entero por encima de 0; si incluye el 0, no hay diferencia clara en ningún sentido
    if (sel.ciLow! > 0) return { kind: 'empeora', text: `${what}: peor que el actual, se descarta.` };
    return { kind: 'ruido', text: `${what}: sin diferencia clara (el intervalo incluye el 0, así que puede ser azar). No se cambia.` };
  }
  // el intervalo del 95 % queda por debajo de 0; enmienda 1: también con la corrección por comparaciones múltiples
  if (MULTIPLE_RE.test(ch.reason)) {
    const m = ADJ_LIMIT_RE.exec(ch.reason);
    const adj = m ? Number(m[1].replace(',', '.')) : NaN;
    const limit = Number.isFinite(adj) ? ` el límite alto pasa a ${milli(adj)} milésimas y` : '';
    return {
      kind: 'comparaciones',
      text: `${what}, pero al corregir por probar varios aspirantes a la vez${limit} no queda por debajo de 0: la mejora puede ser azar. No se cambia.`,
    };
  }
  if (fr.delta !== undefined && fr.delta > 0) {
    return {
      kind: 'no-confirma',
      text: `${what}, pero no se confirmó en la última semana: allí subió ${milliAbs(fr.delta)} milésimas con ${plural(fr.n, 'partido')}. No se cambia.`,
    };
  }
  if (ch.worse.length) {
    return { kind: 'efecto-lateral', text: `${what}, pero empeoró de forma significativa el error de ${worsePlain(ch.worse)}. No se cambia.` };
  }
  // pasó todas las comprobaciones: otro aspirante mejoró más y solo se adopta uno (enmienda 2; antes, uno por parámetro).
  // Sin confirmación publicada (fresh.delta) no pudo pasarlas: eso no se presenta como «también cumplía la regla»
  const best = round?.tested?.find((t) => t !== ch && t.decision === 'adoptado');
  if (fr.delta !== undefined && (best || BEATEN_RE.test(ch.reason))) {
    const sameParam = best?.paramId === ch.paramId;
    // los textos de los valores llegan del pipeline («0.0019»): solo ellos pasan por localizeDecimals (nunca la frase
    // entera, que lleva miles con punto: «1.513 partidos»)
    const v = (x: string) => localizeDecimals(x);
    const other = !best
      ? 'otro aspirante de la ronda'
      : sameParam
        ? `el otro valor vecino (${v(best.toText)})`
        : `«${best.label || best.paramId}» (${v(best.fromText)} → ${v(best.toText)})`;
    const cmp = best?.select.delta !== undefined ? ` (${milli(best.select.delta)} frente a ${milli(sel.delta)} milésimas)` : '';
    const rule = sameParam ? 'solo se adopta uno de los dos valores vecinos' : 'como mucho se adopta un cambio por ronda';
    return { kind: 'superado', text: `${what}: también cumplía la regla, pero ${other} mejoró más${cmp} y ${rule}. Este no se adopta.` };
  }
  const why = reasonClause(ch.reason);
  return { kind: 'ruido', text: `${what}, pero no cumplió la regla${why ? ` (${why})` : ''}. No se cambia.` };
}

/** Pruebas de una ronda agrupadas por parámetro (en el orden en que aparecen; sin etiqueta, la del id). */
export function groupByParam(tested: readonly LearningChallenger[]): { paramId: string; label: string; items: LearningChallenger[] }[] {
  const out: { paramId: string; label: string; items: LearningChallenger[] }[] = [];
  for (const t of tested) {
    const g = out.find((x) => x.paramId === t.paramId);
    if (g) g.items.push(t);
    else out.push({ paramId: t.paramId, label: t.label || t.paramId, items: [t] });
  }
  return out;
}

/** «1 prueba» / «6 pruebas» (como el pipeline: sin separador de miles). */
const pruebas = (n: number) => `${n} ${n === 1 ? 'prueba' : 'pruebas'}`;

/**
 * Resumen de una ronda, con la MISMA redacción que la portada (pipeline/learning/publish.ts → roundSummaryText):
 *  - con adopción: «Adoptado: <etiqueta> <de> → <a>.» (varias, separadas por «; »);
 *  - si k ≥ 1 aspirantes rechazados tenían el intervalo de la selección entero por debajo de 0: «k de n pruebas
 *    mejoraron su objetivo pero no superaron las demás comprobaciones; no se cambia nada.» (k = 1: «mejoró … superó»);
 *  - si todas son «sin datos»: «Sin datos suficientes en las n pruebas; no se cambia nada.» (n = 1: «en la única prueba»);
 *  - si no: «n pruebas, ninguna mejora significativa; no se cambia nada.».
 * Los textos de los valores llegan como los publica el pipeline: al mostrarlo, localizeDecimals.
 */
export function roundSummary(r: Pick<LearningRound, 'tested'>): string {
  const tested = r.tested;
  const n = tested.length;
  const adopted = tested.filter((t) => t.decision === 'adoptado');
  if (adopted.length) return `Adoptado: ${adopted.map((t) => `${t.label || t.paramId} ${t.fromText} → ${t.toText}`).join('; ')}.`;
  const k = tested.filter((t) => t.decision === 'rechazado' && t.select.ciHigh !== undefined && t.select.ciHigh < 0).length;
  if (k >= 1) return `${k} de ${pruebas(n)} ${k === 1 ? 'mejoró su objetivo pero no superó' : 'mejoraron su objetivo pero no superaron'} las demás comprobaciones; no se cambia nada.`;
  if (n >= 1 && tested.every((t) => t.decision === 'sin datos')) {
    return n === 1 ? 'Sin datos suficientes en la única prueba; no se cambia nada.' : `Sin datos suficientes en las ${n} pruebas; no se cambia nada.`;
  }
  return `${pruebas(n)}, ninguna mejora significativa; no se cambia nada.`;
}

/** Etiqueta legible de un id de parámetro. */
export function paramLabel(params: readonly LearningParam[], id: string): string {
  return params.find((p) => p.id === id)?.label || id;
}

// ---------------------------------------------------------------------------
// Ritmo de actualización
// ---------------------------------------------------------------------------

export interface Cadence {
  /** publicaciones en orden cronológico (ms) */
  builds: number[];
  /** huecos entre publicaciones consecutivas (h), cronológicos */
  gaps: { from: number; to: number; hours: number }[];
  /** publicaciones de las últimas 24 h */
  last24h: number;
}

export function cadence(recentBuilds: readonly string[], now: number): Cadence {
  const builds = [...new Set(recentBuilds.map((b) => Date.parse(b)).filter((t) => Number.isFinite(t) && t <= now + HOUR_MS))].sort((a, b) => a - b);
  const gaps = builds.slice(1).map((t, i) => ({ from: builds[i], to: t, hours: (t - builds[i]) / HOUR_MS }));
  return { builds, gaps, last24h: builds.filter((t) => now - t <= 24 * HOUR_MS).length };
}

/** «cada 1,0 h» / «cada 45 min». */
export function everyText(hours: number): string {
  if (hours < 1) return `cada ${Math.max(1, Math.round(hours * 60))} min`;
  return `cada ${num(hours, 1)} h`;
}

/** Ventana de la mediana y del hueco máximo publicados (pipeline/learning/publish.ts → updatesOf): 7 días. */
export const CADENCE_WINDOW_MS = 7 * DAY_MS;

/**
 * Inicio del registro de publicaciones (ms): updates.recordedSince; si no es válido (archivo anterior al campo), la
 * publicación más antigua de recentBuilds y, sin ninguna, generatedAt. NaN si nada es una fecha válida.
 */
export function recordedSinceTime(u: Pick<LearningUpdates, 'recordedSince' | 'recentBuilds' | 'generatedAt'>): number {
  const since = Date.parse(u.recordedSince);
  if (Number.isFinite(since)) return since;
  const builds = (u.recentBuilds ?? []).map((b) => Date.parse(b)).filter((t) => Number.isFinite(t));
  return builds.length ? Math.min(...builds) : Date.parse(u.generatedAt);
}

/**
 * Un instante para «desde …», en la zona horaria local: «las 16:34» si es el mismo día que `now`; si no, «el jue 3 dic,
 * 16:34» (shortDate + time, como el resto de la página).
 */
export function sinceClockText(t: number, now: number): string {
  return dayKey(t) === dayKey(now) ? `las ${time(t)}` : `el ${shortDate(t)}, ${time(t)}`;
}

/** Qué parte de las ventanas del ritmo cubre el registro de publicaciones. */
export interface CadenceCoverage {
  /** inicio del registro (ms; NaN si no consta) */
  since: number;
  /** el registro empieza después de generatedAt − 7 días: la mediana y el hueco máximo solo cubren desde `since` */
  partialWindow: boolean;
  /** el registro empieza dentro de las últimas 24 h: el recuento de 24 h solo cubre desde `since` */
  partialDay: boolean;
  /** `since` para «desde …»: «las 16:34» / «el jue 3 dic, 16:34» (vacío si no consta) */
  sinceText: string;
}

/**
 * Cobertura del registro de publicaciones. Con 7 días o más de registro, ninguna ventana es parcial y la página dice lo
 * de siempre («últimos 7 días», «N publicaciones en 24 h»); con menos, dice desde cuándo cuentan sus cifras.
 */
export function cadenceCoverage(u: Pick<LearningUpdates, 'recordedSince' | 'recentBuilds' | 'generatedAt'>, now: number): CadenceCoverage {
  const since = recordedSinceTime(u);
  const gen = Date.parse(u.generatedAt);
  const ok = Number.isFinite(since);
  return {
    since,
    partialWindow: ok && since > (Number.isFinite(gen) ? gen : now) - CADENCE_WINDOW_MS,
    partialDay: ok && since > now - DAY_MS,
    sinceText: ok ? sinceClockText(since, now) : '',
  };
}

/** «antes de las 16:34» / «antes del jue 3 dic, 16:34» (leyenda del tramo sin registro). */
export function beforeSinceText(cov: CadenceCoverage): string {
  return cov.sinceText.startsWith('el ') ? `antes del ${cov.sinceText.slice(3)}` : `antes de ${cov.sinceText}`;
}

/** Pista de «Ritmo (mediana)»: «últimos 7 días» o, con un registro más corto, «desde las 16:34 (inicio del registro)». */
export function cadenceWindowText(cov: CadenceCoverage): string {
  return cov.partialWindow ? `desde ${cov.sinceText} (inicio del registro)` : 'últimos 7 días';
}

/** Recuento de las últimas 24 h: «5 publicaciones en 24 h» o, con un registro más corto, «3 publicaciones desde las 16:34». */
export function last24hText(n: number, cov: CadenceCoverage): string {
  const pubs = plural(n, 'publicación', 'publicaciones');
  return cov.partialDay ? `${pubs} desde ${cov.sinceText}` : `${pubs} en 24 h`;
}

/** Nota de la mediana en «Publicado»: «(mediana)» o «(mediana desde las 16:34)». */
export function medianNoteText(cov: CadenceCoverage): string {
  return cov.partialWindow ? `(mediana desde ${cov.sinceText})` : '(mediana)';
}

/** Pie del ritmo: el ritmo real y su peor hueco, y con un registro de menos de 7 días, que solo cubre lo registrado. */
export function cadenceCaption(cov: CadenceCoverage): string {
  const base =
    'Cada publicación descarga resultados y cuotas, reajusta el modelo y vuelve a guardar las predicciones de los próximos partidos. Las tareas programadas pueden retrasarse; aquí se ve el ritmo real, con su peor hueco';
  return cov.partialWindow ? `${base}, pero solo desde ${cov.sinceText}, cuando empezó este registro de publicaciones: lo anterior no consta.` : `${base}.`;
}

/** Tramo mínimo del eje del ritmo de publicación. */
export const CADENCE_MIN_SPAN_MS = 24 * HOUR_MS;

/**
 * Eje del ritmo de publicación: de la primera publicación (como mucho 7 días atrás) hasta ahora, con un tramo mínimo de
 * 24 h que se completa HACIA ATRÁS. Así «Ahora» queda siempre en el borde derecho, también con una sola publicación.
 */
export function cadenceAxis(builds: readonly number[], now: number): { start: number; end: number } {
  const end = Math.max(now, builds[builds.length - 1] ?? now);
  let start = Math.max(builds[0] ?? end - DAY_MS, end - 7 * DAY_MS);
  if (end - start < CADENCE_MIN_SPAN_MS) start = end - CADENCE_MIN_SPAN_MS;
  return { start, end };
}

/** Ancho de un carácter de las etiquetas de día del ritmo (IBM Plex Mono a 10 px: 0,6 em). */
export const CADENCE_LABEL_CHAR_PX = 6;
/** Separación mínima (px) entre dos etiquetas de día. */
export const CADENCE_LABEL_GAP_PX = 6;

/**
 * Etiquetas de día del ritmo de publicación que caben sin pisarse. Cada etiqueta va 3 px a la derecha de su medianoche;
 * si los días quedan más juntos que lo que ocupa una etiqueta, se etiqueta uno de cada k (siempre el más reciente) y se
 * descarta cualquiera que aún se pisara con la siguiente. La más reciente se recorta hacia la izquierda para no salirse
 * por el borde derecho (`right`). Las líneas de medianoche se siguen dibujando todas: esto solo decide los textos.
 */
export function cadenceDayLabels(
  days: readonly number[],
  xOf: (t: number) => number,
  right: number,
  text: (t: number) => string,
  charPx = CADENCE_LABEL_CHAR_PX,
): { t: number; x: number; text: string }[] {
  if (!days.length) return [];
  const items = days.map((t) => ({ t, text: text(t), w: text(t).length * charPx }));
  const maxW = Math.max(...items.map((i) => i.w));
  const perDay = days.length > 1 ? (xOf(days[days.length - 1]) - xOf(days[0])) / (days.length - 1) : Infinity;
  const need = maxW + CADENCE_LABEL_GAP_PX;
  const step = perDay >= need ? 1 : Math.ceil(need / Math.max(perDay, 1));
  const out: { t: number; x: number; text: string }[] = [];
  let limit = Infinity; // borde izquierdo de la etiqueta ya colocada a la derecha
  for (let i = items.length - 1; i >= 0; i -= step) {
    const it = items[i];
    let x = xOf(it.t) + 3;
    if (!out.length) x = Math.min(x, right - it.w);
    if (out.length && x + it.w + CADENCE_LABEL_GAP_PX > limit) continue;
    out.push({ t: it.t, x, text: it.text });
    limit = x;
  }
  return out.reverse();
}
