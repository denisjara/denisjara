/**
 * Datos envejecidos en el cliente: la versión portátil (un solo HTML con los datos dentro) puede abrirse sin conexión
 * horas o días después de generarse, y la web normal puede quedarse abierta sin recargar. Con el reloj del usuario:
 *
 *  - Un partido que en los datos está «en vivo» solo se muestra en vivo si su último dato (descarga de ESPN del build o
 *    lectura en vivo de ESPN) tiene menos de 15 min, o mientras la primera consulta en vivo a ESPN está en curso. Si
 *    no: ni «EN VIVO» pulsante, ni minuto, ni cuenta en «N en vivo»; se marca «Sin actualizar», con la hora del último
 *    dato y su marcador como provisional. Sin hora del último dato, se juzga por el saque (más de 3 h). `isStaleLive`
 *    es la ÚNICA regla.
 *  - La portada nombra sus dos días (home.today y home.tomorrow, días de Europe/Madrid, la zona del pipeline) por el
 *    día en que se juegan sus partidos EN LA ZONA DEL USUARIO, respecto a su hoy: nunca llama «ayer» a partidos que se
 *    juegan hoy ni «hoy» a los de un día anterior. El aviso de datos de otro día solo sale si sus partidos ya son de un
 *    día pasado y en Madrid ha empezado un día que los datos aún no tienen (o el reloj va por detrás).
 *
 * Con datos frescos todo esto no cambia nada (mismo día, partidos en vivo con un dato reciente).
 *
 * Funciones puras (sin DOM ni red) + el reloj compartido; el hook de los componentes está en lib/useLiveFreshness.ts.
 */
import { useEffect, useState } from 'react';
import type { MatchSummary, MetaFile } from '../../types/data';
import { capitalize, dayKey, fromDayKey, relativeDay, shortDate, time, timeAgo } from './format';

/** Sin hora del último dato, un «en vivo» con más de 3 h desde el saque ya no se cree. */
export const STALE_LIVE_AFTER_MS = 3 * 3_600_000;
/**
 * Antigüedad máxima del último dato de un partido «en vivo» para mostrarlo en vivo (con minuto y pulso). Cubre el sondeo
 * de ESPN (60 s, con reintentos de hasta 10 min); un dato más viejo ya no dice qué pasa ahora, se haya sacado hace
 * 20 min o hace 3 h (prórroga y penaltis incluidos).
 */
export const LIVE_CONFIRMED_MS = 15 * 60_000;
/** Con datos de otro día: por debajo de esta antigüedad se dice «aún no se han actualizado», no «sin conexión». */
export const RECENT_DATA_MS = 2 * 3_600_000;

type Instant = string | number | Date | null | undefined;
const ms = (x: Instant): number => (typeof x === 'number' ? x : x instanceof Date ? x.getTime() : typeof x === 'string' && x ? Date.parse(x) : NaN);

// Partidos cuya primera consulta en vivo a ESPN está en curso (lib/live.ts los marca y desmarca). Mientras tanto su
// «en vivo» de los datos no se da por envejecido: así, con ESPN funcionando, al abrir la página no parpadea «Sin
// actualizar» antes de la primera lectura. Si la consulta falla, se desmarca y manda la antigüedad del dato.
const awaitingLive = new Set<string>();

/** Marca (true) o desmarca (false) partidos con la primera consulta en vivo en curso. */
export function setLiveAwaiting(ids: Iterable<string>, awaiting: boolean): void {
  for (const id of ids) {
    if (awaiting) awaitingLive.add(id);
    else awaitingLive.delete(id);
  }
}

/** ¿Está en curso la primera consulta en vivo de este partido? */
export function isLiveAwaiting(id: string | undefined): boolean {
  return !!id && awaitingLive.has(id);
}

/**
 * true si `match` figura en vivo pero no hay un dato que lo confirme: el último dato (`dataAt`: descarga de ESPN del
 * build, generatedAt o lectura en vivo) tiene 15 min o más según el reloj del usuario (`now`), y no hay una primera
 * consulta en vivo en curso. Un dato posterior a `now` (reloj atrasado) lo confirma. Sin `dataAt` válido se juzga por
 * el saque: envejecido con más de 3 h (sin saque válido, no se juzga).
 */
export function isStaleLive(
  match: (Pick<MatchSummary, 'status' | 'date'> & { id?: string }) | null | undefined,
  now: Instant,
  dataAt?: Instant,
): boolean {
  if (!match || match.status !== 'live') return false;
  const t = ms(now);
  if (!Number.isFinite(t) || isLiveAwaiting(match.id)) return false;
  const at = ms(dataAt);
  if (Number.isFinite(at)) return t - at >= LIVE_CONFIRMED_MS;
  const kick = ms(match.date);
  return Number.isFinite(kick) && t - kick > STALE_LIVE_AFTER_MS;
}

/** Lo que la interfaz necesita de un partido en vivo: si está «sin actualizar» y la hora del último dato. */
export interface LiveFreshness {
  stale: boolean;
  /** epoch ms del último dato conocido del partido (undefined si no se sabe) */
  at?: number;
}

export const FRESH: LiveFreshness = { stale: false };

/**
 * Instante del último dato sobre el estado de un partido: la lectura en vivo de ESPN si la hay (o la descarga más
 * reciente si es posterior), si no la última descarga de su competición, la de meta.json o la hora del build.
 */
export function lastDataAt(opts: {
  live?: { updatedAt?: number } | null;
  compId?: string;
  meta?: Pick<MetaFile, 'generatedAt' | 'dataUpdatedAt' | 'competitions'> | null;
  /** generatedAt del archivo que trae el partido (si meta.json aún no ha cargado) */
  fallback?: Instant;
}): number | undefined {
  const comp = opts.compId ? opts.meta?.competitions?.find((c) => c.id === opts.compId) : undefined;
  const candidates = [comp?.dataUpdatedAt, opts.meta?.dataUpdatedAt, opts.meta?.generatedAt, opts.fallback].map(ms);
  const data = candidates.find(Number.isFinite);
  const live = ms(opts.live?.updatedAt);
  const all = [data, live].filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
  return all.length ? Math.max(...all) : undefined;
}

/** Regla + hora del último dato en un solo objeto (puro). */
export function liveFreshness(
  match: (Pick<MatchSummary, 'status' | 'date'> & { id?: string }) | null | undefined,
  now: Instant,
  at: number | undefined,
): LiveFreshness {
  if (!match || match.status !== 'live') return FRESH;
  return { stale: isStaleLive(match, now, at), at };
}

/** «a las 22:15» (mismo día que `now`) o «del jue 3 dic a las 22:15»; undefined sin hora válida. */
export function lastDataText(at: Instant, now: Instant = Date.now()): string | undefined {
  const t = ms(at);
  if (!Number.isFinite(t)) return undefined;
  const n = ms(now);
  const sameDay = Number.isFinite(n) && dayKey(t) === dayKey(n);
  return sameDay ? `a las ${time(t)}` : `del ${shortDate(t)} a las ${time(t)}`;
}

/** Texto completo (título / lectores de pantalla) de un partido «sin actualizar». */
export function staleLiveTitle(f: LiveFreshness, now: Instant = Date.now()): string {
  const when = lastDataText(f.at, now);
  return `Sin actualizar${when ? `: último dato ${when}` : ''}. El marcador es provisional.`;
}

/** Nota corta bajo un marcador provisional: «Marcador provisional · último dato a las 22:15». */
export function provisionalScoreText(f: LiveFreshness, now: Instant = Date.now()): string {
  const when = lastDataText(f.at, now);
  return `Marcador provisional${when ? ` · último dato ${when}` : ''}`;
}

// ---------------------------------------------------------------------------
// Reloj compartido (un único intervalo para todas las filas en vivo)
// ---------------------------------------------------------------------------
export const CLOCK_TICK_MS = 30_000;
const clockListeners = new Set<(t: number) => void>();
let clockTimer: ReturnType<typeof setInterval> | undefined;

function subscribeClock(fn: (t: number) => void): () => void {
  clockListeners.add(fn);
  if (clockTimer === undefined) {
    clockTimer = setInterval(() => {
      const t = Date.now();
      for (const l of [...clockListeners]) l(t);
    }, CLOCK_TICK_MS);
  }
  fn(Date.now());
  return () => {
    clockListeners.delete(fn);
    if (!clockListeners.size && clockTimer !== undefined) {
      clearInterval(clockTimer);
      clockTimer = undefined;
    }
  };
}

/** Hora actual (epoch ms) que se refresca cada 30 s mientras `enabled`; un solo temporizador para toda la página. */
export function useClock(enabled = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => (enabled ? subscribeClock(setNow) : undefined), [enabled]);
  return now;
}

// ---------------------------------------------------------------------------
// Portada: días de los datos frente a hoy
// ---------------------------------------------------------------------------
export interface DayLabel {
  /** «Hoy», «Mañana», «Ayer» o «Jue 3 dic» (títulos, pestañas) */
  title: string;
  /** «hoy», «mañana», «ayer» o «el jue 3 dic» (dentro de una frase) */
  inline: string;
}

export interface HomeDays {
  /**
   * home.today NO es hoy para el usuario: datos de un día anterior (sin actualizar o sin conexión), o de un día que
   * para él aún no ha empezado (al oeste de España por la tarde, reloj atrasado). Los titulares del pipeline («Hoy se
   * disputan…») pasan entonces a la fecha (`rebaseHeadline`).
   */
  stale: boolean;
  /** día de home.today en la zona del usuario (medianoche local); hoy si generatedAt no es válido */
  day: Date;
  /** nombre del día de home.today y de home.tomorrow respecto a hoy */
  today: DayLabel;
  tomorrow: DayLabel;
  /** aviso ámbar: datos de un día ya pasado sin el día nuevo de Madrid, o reloj del dispositivo atrasado */
  note?: string;
}

/**
 * Zona de los días de la portada: la de pipeline/config.ts (HOME_TIMEZONE). home.today son los partidos del día de
 * generatedAt EN MADRID y home.tomorrow los del día siguiente (pipeline/publish/root.ts).
 */
export const HOME_TIMEZONE = 'Europe/Madrid';

let homeDayFormat: Intl.DateTimeFormat | undefined;
/** Día «YYYY-MM-DD» de un instante en HOME_TIMEZONE ('' si no es válido). */
export function homeDayKey(at: Instant): string {
  const t = ms(at);
  if (!Number.isFinite(t)) return '';
  homeDayFormat ??= new Intl.DateTimeFormat('en-CA', { timeZone: HOME_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
  return homeDayFormat.format(new Date(t));
}

/** Día siguiente a «YYYY-MM-DD» (aritmética de calendario, sin zona). */
function nextDayKey(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/**
 * Día local (zona del usuario) en que se juega la mayoría de unos partidos (empate: el más temprano); undefined sin
 * fechas válidas.
 */
function playedDayKey(kickoffs: readonly Instant[] | undefined): string | undefined {
  const count = new Map<string, number>();
  for (const k of kickoffs ?? []) {
    const t = ms(k);
    if (Number.isFinite(t)) count.set(dayKey(t), (count.get(dayKey(t)) ?? 0) + 1);
  }
  let best: string | undefined;
  let n = 0;
  for (const [key, c] of count) if (c > n || (c === n && best !== undefined && key < best)) [best, n] = [key, c];
  return best;
}

/**
 * Día local de un día de Madrid sin partidos que mirar: el de las 19:00–20:00 de Madrid (18:00 UTC), la hora típica de
 * los partidos de la tarde. En España y al oeste es el mismo día; en Asia y Oceanía, el siguiente.
 */
const typicalDayKey = (homeKey: string): string => dayKey(Date.parse(`${homeKey}T18:00:00Z`));

const RELATIVE = new Set(['Hoy', 'Mañana', 'Ayer']);

/**
 * Día local (zona del usuario, medianoche) de un día de Madrid publicado por el pipeline («YYYY-MM-DD» de daily.json,
 * combo6.json, longshots.json…): el día en que se juegan aquí la mayoría de sus partidos (`kickoffs`) o, sin partidos,
 * el de la hora típica. En España y en América es el mismo día; en Asia y Oceanía suele ser el siguiente.
 */
export function localDayOf(homeKey: string, kickoffs?: readonly Instant[]): Date {
  return fromDayKey(playedDayKey(kickoffs) ?? typicalDayKey(homeKey));
}

/** Nombre de `day` respecto a `now`: «Hoy» / «hoy», «Ayer» / «ayer», «Jue 3 dic» / «el jue 3 dic». */
export function dayLabel(day: Date, now: Date): DayLabel {
  const name = relativeDay(day, now);
  return RELATIVE.has(name) ? { title: name, inline: name.toLowerCase() } : { title: capitalize(name), inline: `el ${name}` };
}

/**
 * Días de la portada. home.today son los partidos del día de Madrid de generatedAt y home.tomorrow los del siguiente;
 * cada lista se nombra por el día en que se juegan sus partidos en la zona del usuario (`kickoffs`: la mayoría; sin
 * partidos, por la hora típica), respecto a su hoy: «Hoy» / «Mañana» con datos al día, «Ayer» / «Hoy» o fechas si no.
 * El aviso (`note`) sale si los partidos de home.today ya son de un día pasado y en Madrid ha empezado un día que los
 * datos aún no tienen, o si el reloj del dispositivo va por detrás. `updatedAt` (meta.dataUpdatedAt, la última descarga
 * de ESPN) da la antigüedad del aviso, igual que el indicador «Actualizado hace…» de la cabecera; sin él, generatedAt.
 */
export function homeDays(
  generatedAt: Instant,
  nowInput: Instant = Date.now(),
  updatedAt?: Instant,
  kickoffs: { today?: readonly Instant[]; tomorrow?: readonly Instant[] } = {},
): HomeDays {
  const nowMs = ms(nowInput);
  const now = new Date(Number.isFinite(nowMs) ? nowMs : Date.now());
  const gen = ms(generatedAt);
  if (!Number.isFinite(gen)) {
    return { stale: false, day: fromDayKey(dayKey(now)), today: { title: 'Hoy', inline: 'hoy' }, tomorrow: { title: 'Mañana', inline: 'mañana' } };
  }
  const homeToday = homeDayKey(gen);
  const homeTomorrow = nextDayKey(homeToday);
  let todayKey = playedDayKey(kickoffs.today) ?? typicalDayKey(homeToday);
  let tomorrowKey = playedDayKey(kickoffs.tomorrow) ?? typicalDayKey(homeTomorrow);
  // dos listas en el mismo día local (horarios muy raros): se nombran por la hora típica, siempre días distintos
  if (tomorrowKey <= todayKey) [todayKey, tomorrowKey] = [typicalDayKey(homeToday), typicalDayKey(homeTomorrow)];
  const day = fromDayKey(todayKey);
  const today = dayLabel(day, now);
  const tomorrow = dayLabel(fromDayKey(tomorrowKey), now);
  const past = todayKey < dayKey(now);
  const note = past || now.getTime() < gen ? staleDayNote(gen, now, updatedAt, day) : undefined;
  return { stale: today.title !== 'Hoy', day, today, tomorrow, ...(note ? { note } : {}) };
}

/**
 * Aviso de datos de otro día: «Datos del jue 3 dic: sin conexión o sin actualizar desde hace 11 h. …». Solo si en
 * Madrid (la zona de los días de la portada) los datos son de otro día que ahora; si son del día de Madrid en curso,
 * son los últimos posibles y no hay aviso. `day` es el día que se nombra (por defecto, el de Madrid de generatedAt);
 * la antigüedad, la de `updatedAt` (última descarga de ESPN) si es válida y no posterior al build.
 */
export function staleDayNote(generatedAt: Instant, nowInput: Instant = Date.now(), updatedAt?: Instant, day?: Date): string | undefined {
  const gen = ms(generatedAt);
  const now = ms(nowInput);
  if (!Number.isFinite(gen) || !Number.isFinite(now) || homeDayKey(gen) === homeDayKey(now)) return undefined;
  const label = `Datos del ${shortDate(day ?? fromDayKey(homeDayKey(gen)))}`;
  if (now < gen) return `${label}: el reloj de este dispositivo va por detrás de la fecha de los datos.`;
  const up = ms(updatedAt);
  const at = Number.isFinite(up) && up <= gen ? up : gen;
  const ago = timeAgo(at, new Date(now));
  if (now - at < RECENT_DATA_MS) return `${label} (${ago}): todavía no se han actualizado para el nuevo día. Los estados y marcadores son los de entonces.`;
  return `${label}: sin conexión o sin actualizar desde ${ago}. Los estados y marcadores son los de entonces.`;
}

/**
 * Titulares del día escritos por el pipeline («Hoy se disputan 26 partidos…», «hoy» de Madrid): si home.today no es hoy
 * para el usuario (`stale`), «Hoy» pasa a ser su fecha («El jue 3 dic se disputan…»). Si lo es, sin cambios.
 */
export function rebaseHeadline(text: string, days: Pick<HomeDays, 'stale' | 'day'>): string {
  if (!days.stale) return text;
  return text.replace(/^Hoy\b/, `El ${shortDate(days.day)}`);
}

/** Cuenta los partidos realmente en vivo (excluye los «en vivo» envejecidos). */
export function countLive<T extends Pick<MatchSummary, 'status' | 'date'>>(matches: readonly T[], isStale: (m: T) => boolean): number {
  return matches.filter((m) => m.status === 'live' && !isStale(m)).length;
}

