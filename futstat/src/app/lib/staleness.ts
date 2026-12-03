/**
 * Datos envejecidos en el cliente: la versión portátil (un solo HTML con los datos dentro) puede abrirse sin conexión
 * horas o días después de generarse, y la web normal puede quedarse abierta sin recargar. Con el reloj del usuario:
 *
 *  - Un partido que en los datos está «en vivo» pero empezó hace más de 3 h (y sin un dato de los últimos 15 min que
 *    lo confirme) NO se muestra en vivo: ni «EN VIVO» pulsante, ni minuto, ni cuenta en «N en vivo». Se marca «Sin
 *    actualizar», con la hora del último dato y su marcador como provisional. `isStaleLive` es la ÚNICA regla.
 *  - La portada nombra los días por la fecha de los DATOS (home.json generatedAt, en la zona del usuario) y no por la de
 *    hoy: si los datos son de otro día, nunca llama «hoy» a los partidos de un día anterior y lo dice en un aviso.
 *
 * Con datos frescos todo esto no cambia nada (mismo día, partidos en vivo de menos de 3 h).
 *
 * Funciones puras (sin DOM ni red) + el reloj compartido; el hook de los componentes está en lib/useLiveFreshness.ts.
 */
import { useEffect, useState } from 'react';
import type { MatchSummary, MetaFile } from '../../types/data';
import { capitalize, dayKey, fromDayKey, relativeDay, shortDate, time, timeAgo } from './format';

/** Un «en vivo» de los datos con más de 3 h desde el saque ya no se cree sin un dato reciente. */
export const STALE_LIVE_AFTER_MS = 3 * 3_600_000;
/**
 * Un dato de hace menos de esto confirma que el partido sigue en juego aunque pasen 3 h del saque (prórroga y penaltis,
 * interrupciones largas). Cubre el sondeo de ESPN (60 s, con reintentos de hasta 10 min).
 */
export const LIVE_CONFIRMED_MS = 15 * 60_000;
/** Con datos de otro día: por debajo de esta antigüedad se dice «aún no se han actualizado», no «sin conexión». */
export const RECENT_DATA_MS = 2 * 3_600_000;

type Instant = string | number | Date | null | undefined;
const ms = (x: Instant): number => (typeof x === 'number' ? x : x instanceof Date ? x.getTime() : typeof x === 'string' && x ? Date.parse(x) : NaN);

/**
 * true si `match` figura en vivo pero su saque fue hace más de 3 h según el reloj del usuario (`now`) y el último dato
 * (`dataAt`: generatedAt de los datos, descarga de ESPN o lectura en vivo) es anterior a `now` (y no de los últimos
 * 15 min). Sin fecha de saque válida no se puede juzgar: false.
 */
export function isStaleLive(match: Pick<MatchSummary, 'status' | 'date'> | null | undefined, now: Instant, dataAt?: Instant): boolean {
  if (!match || match.status !== 'live') return false;
  const t = ms(now);
  const kick = ms(match.date);
  if (!Number.isFinite(t) || !Number.isFinite(kick) || t - kick <= STALE_LIVE_AFTER_MS) return false;
  const at = ms(dataAt);
  // un dato posterior a `now` (reloj atrasado) o muy reciente confirma el «en vivo»
  if (Number.isFinite(at) && t - at < LIVE_CONFIRMED_MS) return false;
  return true;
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
export function liveFreshness(match: Pick<MatchSummary, 'status' | 'date'> | null | undefined, now: Instant, at: number | undefined): LiveFreshness {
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
  /** los datos son de otro día que el del reloj del usuario */
  stale: boolean;
  /** día de los datos (medianoche local); hoy si generatedAt no es válido */
  day: Date;
  /** nombre del día de home.today y de home.tomorrow respecto a hoy */
  today: DayLabel;
  tomorrow: DayLabel;
  /** aviso ámbar cuando `stale` */
  note?: string;
}

const RELATIVE = new Set(['Hoy', 'Mañana', 'Ayer']);

/** Nombre de `day` respecto a `now`: «Hoy» / «hoy», «Ayer» / «ayer», «Jue 3 dic» / «el jue 3 dic». */
export function dayLabel(day: Date, now: Date): DayLabel {
  const name = relativeDay(day, now);
  return RELATIVE.has(name) ? { title: name, inline: name.toLowerCase() } : { title: capitalize(name), inline: `el ${name}` };
}

/**
 * Días de la portada. home.today son los partidos del día de generatedAt y home.tomorrow los del siguiente: si ese día
 * (en la zona del usuario) no es hoy, se nombran respecto a hoy («Ayer», «Hoy», «Jue 3 dic»…) y se añade un aviso.
 * `updatedAt` (meta.dataUpdatedAt, la última descarga de ESPN) da la antigüedad del aviso, igual que el indicador
 * «Actualizado hace…» de la cabecera; sin él, generatedAt.
 */
export function homeDays(generatedAt: Instant, nowInput: Instant = Date.now(), updatedAt?: Instant): HomeDays {
  const nowMs = ms(nowInput);
  const now = new Date(Number.isFinite(nowMs) ? nowMs : Date.now());
  const gen = ms(generatedAt);
  const fresh: HomeDays = {
    stale: false,
    day: fromDayKey(dayKey(Number.isFinite(gen) ? gen : now)),
    today: { title: 'Hoy', inline: 'hoy' },
    tomorrow: { title: 'Mañana', inline: 'mañana' },
  };
  if (!Number.isFinite(gen) || dayKey(gen) === dayKey(now)) return fresh;
  const day = fromDayKey(dayKey(gen));
  const next = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
  return { stale: true, day, today: dayLabel(day, now), tomorrow: dayLabel(next, now), note: staleDayNote(gen, now, updatedAt) };
}

/**
 * Aviso de datos de otro día: «Datos del jue 3 dic: sin conexión o sin actualizar desde hace 11 h. …». El día es el de
 * generatedAt; la antigüedad, la de `updatedAt` (última descarga de ESPN) si es válida y no posterior al build.
 */
export function staleDayNote(generatedAt: Instant, nowInput: Instant = Date.now(), updatedAt?: Instant): string | undefined {
  const gen = ms(generatedAt);
  const now = ms(nowInput);
  if (!Number.isFinite(gen) || !Number.isFinite(now) || dayKey(gen) === dayKey(now)) return undefined;
  const label = `Datos del ${shortDate(gen)}`;
  if (now < gen) return `${label}: el reloj de este dispositivo va por detrás de la fecha de los datos.`;
  const up = ms(updatedAt);
  const at = Number.isFinite(up) && up <= gen ? up : gen;
  const ago = timeAgo(at, new Date(now));
  if (now - at < RECENT_DATA_MS) return `${label} (${ago}): todavía no se han actualizado para el nuevo día. Los estados y marcadores son los de entonces.`;
  return `${label}: sin conexión o sin actualizar desde ${ago}. Los estados y marcadores son los de entonces.`;
}

/**
 * Titulares del día escritos por el pipeline («Hoy se disputan 26 partidos…»): con datos de otro día, «Hoy» pasa a
 * ser la fecha de los datos («El jue 3 dic se disputan…»). Con datos de hoy, sin cambios.
 */
export function rebaseHeadline(text: string, days: Pick<HomeDays, 'stale' | 'day'>): string {
  if (!days.stale) return text;
  return text.replace(/^Hoy\b/, `El ${shortDate(days.day)}`);
}

/** Cuenta los partidos realmente en vivo (excluye los «en vivo» envejecidos). */
export function countLive<T extends Pick<MatchSummary, 'status' | 'date'>>(matches: readonly T[], isStale: (m: T) => boolean): number {
  return matches.filter((m) => m.status === 'live' && !isStale(m)).length;
}

