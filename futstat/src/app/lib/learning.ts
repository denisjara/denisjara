/**
 * Utilidades puras de la página «Aprendizaje» (learning.json): agregados de semanas del registro en vivo, frase de
 * estado, textos de la evidencia de cada prueba campeón/aspirante y ritmo de actualizaciones.
 * Sin React: se prueban en tests/app/learning-ui.test.ts.
 */
import type { LearningChallenger, LearningFile, LearningParam, LearningRound, LearningTrend, LearningWeek } from '../../types/data';
import { int, num, pct, plural, shortDate } from './format';
import { localizeDecimals } from './picks';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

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
  if (!t || t.verdict === 'sin datos') return 'aún no hay partidos suficientes para compararlas con las 4 anteriores';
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
    const since = live.since ? ` el ${shortDate(live.since)}` : '';
    const rec = live.records
      ? `${plural(live.records, 'predicción guardada', 'predicciones guardadas')} antes del partido ${live.records === 1 ? 'espera' : 'esperan'} su resultado`
      : 'aún no hay predicciones guardadas';
    return {
      hasLive: false,
      sentence: `El registro en vivo empezó${since}: ${rec}. Todavía no hay partidos liquidados, así que no se puede decir si el modelo mejora; mientras tanto, el backtest reconstruido se muestra aparte.`,
    };
  }
  const parts: string[] = [
    `Últimas ${recent.weeks === 1 ? 'semana' : `${recent.weeks} semanas`} (desde el ${shortDate(recent.from ?? '')}, ${plural(recent.n, 'partido')}): acierto 1X2 ${pct(recent.accuracy, 1)}`,
  ];
  if (recent.market) parts[0] += ` (en los ${int(recent.market.n)} con cuota: modelo ${pct(recent.market.modelAccuracy, 1)}, mercado ${pct(recent.market.accuracy, 1)})`;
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
    .replace(/\s+equipo$/i, ' por equipo');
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

export type EvidenceKind = 'adoptado' | 'empeora' | 'ruido' | 'no-confirma' | 'efecto-lateral' | 'sin-datos';

/** Evidencia de una prueba en español llano (qué pasó y por qué se decidió así). */
export function challengerEvidence(ch: LearningChallenger, round?: Pick<LearningRound, 'windows'>): { kind: EvidenceKind; text: string } {
  const sel = ch.select;
  const fr = ch.fresh;
  const target = targetPlain(ch.target);
  const wk = round ? windowWeeks(round.windows.select.from, round.windows.select.to) : undefined;
  const inSel = wk ? `en ${plural(wk, 'semana')} con ${int(sel.n)} partidos` : `en la selección, con ${int(sel.n)} partidos`;
  const lastWeek = `la última semana (${int(fr.n)} partidos)`;

  if (ch.decision === 'sin datos' || sel.delta === undefined) {
    return {
      kind: 'sin-datos',
      text: `No había partidos suficientes con datos de ${target}: ${int(sel.n)} en la selección y ${int(fr.n)} en la última semana. No se cambia nada hasta que los haya.`,
    };
  }
  const ci = sel.ciLow !== undefined && sel.ciHigh !== undefined ? ` (intervalo del 95 % ${ciMilli(sel.ciLow, sel.ciHigh)})` : '';
  if (ch.decision === 'adoptado') {
    const conf = fr.delta !== undefined ? ` y se confirmó en la última semana (${int(fr.n)} partidos: ${milli(fr.delta)})` : '';
    return { kind: 'adoptado', text: `Bajó el error de ${target} ${milliAbs(sel.delta)} milésimas ${inSel}${ci}${conf}. Sin efectos negativos significativos: se adopta.` };
  }
  // rechazado: el primer motivo que aplica según la regla
  if (sel.ciHigh === undefined || sel.ciHigh >= 0) {
    if (sel.delta > 0) return { kind: 'empeora', text: `Subió el error de ${target} ${milliAbs(sel.delta)} milésimas ${inSel}${ci}. Peor que el actual: se descarta.` };
    return {
      kind: 'ruido',
      text: `El error de ${target} cambió ${milli(sel.delta)} milésimas ${inSel}${ci}, pero el intervalo incluye el 0: puede ser azar. No se cambia.`,
    };
  }
  if (fr.delta !== undefined && fr.delta > 0) {
    return {
      kind: 'no-confirma',
      text: `Bajó el error de ${target} ${milliAbs(sel.delta)} milésimas ${inSel}${ci}, pero no se confirmó en ${lastWeek}: allí subió ${milliAbs(fr.delta)}. No se cambia.`,
    };
  }
  if (ch.worse.length) {
    return {
      kind: 'efecto-lateral',
      text: `Bajó el error de ${target} ${milliAbs(sel.delta)} milésimas ${inSel}${ci}, pero empeoró de forma significativa el error de ${worsePlain(ch.worse)}. No se cambia.`,
    };
  }
  return { kind: 'ruido', text: `${localizeDecimals(ch.reason || 'No cumple la regla.')} No se cambia.` };
}

/** Pruebas de una ronda agrupadas por parámetro (en el orden en que aparecen). */
export function groupByParam(tested: readonly LearningChallenger[]): { paramId: string; label: string; items: LearningChallenger[] }[] {
  const out: { paramId: string; label: string; items: LearningChallenger[] }[] = [];
  for (const t of tested) {
    const g = out.find((x) => x.paramId === t.paramId);
    if (g) g.items.push(t);
    else out.push({ paramId: t.paramId, label: t.label, items: [t] });
  }
  return out;
}

/** Resumen de una ronda: «6 pruebas · 1 cambio adoptado» / «ninguna mejora significativa». */
export function roundSummary(r: LearningRound): string {
  const adopted = r.tested.filter((t) => t.decision === 'adoptado').length;
  const noData = r.tested.filter((t) => t.decision === 'sin datos').length;
  const head = plural(r.tested.length, 'prueba');
  if (adopted) return `${head} · ${plural(adopted, 'cambio adoptado', 'cambios adoptados')}`;
  if (noData === r.tested.length) return `${head} · sin datos suficientes: no se cambia nada`;
  return `${head} · ninguna mejora significativa: no se cambia nada`;
}

/** Etiqueta legible de un id de parámetro. */
export function paramLabel(params: readonly LearningParam[], id: string): string {
  return params.find((p) => p.id === id)?.label ?? id;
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
