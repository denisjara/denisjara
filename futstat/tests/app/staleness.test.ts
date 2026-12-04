/**
 * Datos envejecidos en el cliente (src/app/lib/staleness.ts) y su uso en la interfaz.
 *
 * Caso real: la versión portátil (FutStat-Lab.html) abierta SIN conexión horas o días después de generarse. Un partido
 * que en los datos estaba «en vivo» no puede seguir «EN VIVO 84'» para siempre ni contar en «N en vivo», y la portada
 * no puede llamar «hoy» a los partidos de un día anterior. Con datos frescos nada cambia.
 *
 * Todo el archivo corre en Europe/Madrid con un reloj fijo (vi.setSystemTime).
 */
const PREV_TZ = process.env.TZ;
process.env.TZ = 'Europe/Madrid';

import fs from 'node:fs';
import path from 'node:path';
import { createElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HomeFile, MatchFile, MatchSummary, MetaFile } from '../../src/types/data';
import {
  FRESH,
  LIVE_CONFIRMED_MS,
  STALE_LIVE_AFTER_MS,
  countLive,
  dayLabel,
  homeDays,
  isStaleLive,
  lastDataAt,
  lastDataText,
  liveFreshness,
  provisionalScoreText,
  rebaseHeadline,
  staleDayNote,
  staleLiveTitle,
} from '../../src/app/lib/staleness';

const ROOT = path.resolve(__dirname, '../..');
const H = 3_600_000;
const MIN = 60_000;

afterAll(() => {
  if (PREV_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = PREV_TZ;
});

/** Instantáneas del caso reproducido: datos generados el jue 3 dic a las 22:40 (Madrid), saque de los «en vivo» 21:00. */
const GEN = '2026-12-03T21:40:47Z';
const KICK = '2026-12-03T20:00:00Z';
const FRESH_TIME = '2026-12-03T21:50:00Z'; // 9 min después de los datos: el «en vivo» se cree
const REAL_TIME = '2026-12-03T22:26:00Z'; // 46 min después (hallazgo): en ventana de juego, pero sin dato reciente
const NEXT_MORNING = '2026-12-04T09:00:00Z'; // al día siguiente, sin conexión

const live = (date = KICK, extra: Partial<MatchSummary> = {}) => ({ status: 'live' as const, date, ...extra });

describe('isStaleLive: la única regla del «en vivo» envejecido', () => {
  it('en vivo con saque hace más de 3 h y dato antiguo → envejecido', () => {
    expect(isStaleLive(live(), NEXT_MORNING, GEN)).toBe(true);
    const kick = Date.parse(KICK);
    expect(isStaleLive(live(), kick + STALE_LIVE_AFTER_MS + MIN, GEN)).toBe(true);
  });

  it('con un dato de menos de 15 min sigue en vivo; con uno más viejo no, aunque no hayan pasado 3 h del saque', () => {
    expect(isStaleLive(live(), FRESH_TIME, GEN)).toBe(false);
    expect(isStaleLive(live(), REAL_TIME, GEN)).toBe(true); // 22:26 con datos de 21:40 (el hallazgo)
    const kick = Date.parse(KICK);
    expect(isStaleLive(live(), kick + 2 * H, kick + 2 * H - MIN)).toBe(false);
    expect(isStaleLive(live(), kick + 30 * MIN, kick + 10 * MIN)).toBe(true);
  });

  it('un dato de los últimos 15 min (o posterior al reloj) confirma el «en vivo» aunque pasen 3 h', () => {
    const now = Date.parse(KICK) + 3.5 * H;
    expect(isStaleLive(live(), now, now - 5 * MIN)).toBe(false);
    expect(isStaleLive(live(), now, now - LIVE_CONFIRMED_MS + 1)).toBe(false);
    expect(isStaleLive(live(), now, now - LIVE_CONFIRMED_MS)).toBe(true);
    expect(isStaleLive(live(), now, now + H)).toBe(false); // reloj del usuario atrasado
  });

  it('sin hora de los datos se juzga solo por el saque; sin saque válido no se juzga', () => {
    expect(isStaleLive(live(), NEXT_MORNING, undefined)).toBe(true);
    expect(isStaleLive(live(), NEXT_MORNING, 'no-es-fecha')).toBe(true);
    expect(isStaleLive(live(), REAL_TIME, undefined)).toBe(false); // 2 h 26 desde el saque
    expect(isStaleLive(live('no-es-fecha'), NEXT_MORNING, undefined)).toBe(false);
    expect(isStaleLive(live(), Number.NaN, GEN)).toBe(false);
  });

  it('solo afecta a partidos en vivo', () => {
    for (const status of ['scheduled', 'finished', 'postponed', 'cancelled'] as const) {
      expect(isStaleLive({ status, date: KICK }, NEXT_MORNING, GEN)).toBe(false);
    }
    expect(isStaleLive(undefined, NEXT_MORNING, GEN)).toBe(false);
  });

  it('countLive descuenta los envejecidos; liveFreshness solo marca partidos en vivo', () => {
    const ms = [live(), live('2026-12-04T08:30:00Z'), { status: 'finished' as const, date: KICK }];
    expect(countLive(ms, (m) => isStaleLive(m, NEXT_MORNING, Date.parse(NEXT_MORNING) - 5 * MIN))).toBe(2);
    expect(countLive(ms, (m) => isStaleLive(m, NEXT_MORNING, GEN))).toBe(0);
    expect(countLive(ms, (m) => isStaleLive(m, NEXT_MORNING, undefined))).toBe(1);
    expect(countLive(ms, () => false)).toBe(2);
    expect(liveFreshness({ status: 'finished', date: KICK }, NEXT_MORNING, 1)).toBe(FRESH);
    expect(liveFreshness(live(), NEXT_MORNING, Date.parse(GEN))).toEqual({ stale: true, at: Date.parse(GEN) });
  });
});

describe('lastDataAt: hora del último dato de un partido', () => {
  const meta = {
    generatedAt: GEN,
    dataUpdatedAt: '2026-12-03T21:38:00Z',
    competitions: [{ id: 'laliga', dataUpdatedAt: '2026-12-03T19:05:00Z' }],
  } as unknown as MetaFile;

  it('prioridad: descarga de su competición > descarga global > build > archivo', () => {
    expect(lastDataAt({ compId: 'laliga', meta })).toBe(Date.parse('2026-12-03T19:05:00Z'));
    expect(lastDataAt({ compId: 'premier', meta })).toBe(Date.parse('2026-12-03T21:38:00Z'));
    expect(lastDataAt({ meta: { ...meta, dataUpdatedAt: undefined } })).toBe(Date.parse(GEN));
    expect(lastDataAt({ fallback: GEN })).toBe(Date.parse(GEN));
    expect(lastDataAt({})).toBeUndefined();
  });

  it('una lectura en vivo de ESPN más reciente manda', () => {
    const t = Date.parse('2026-12-03T22:50:00Z');
    expect(lastDataAt({ compId: 'laliga', meta, live: { updatedAt: t } })).toBe(t);
    expect(lastDataAt({ live: { updatedAt: t } })).toBe(t);
  });
});

describe('textos del «Sin actualizar»', () => {
  it('hora del último dato: «a las HH:MM» el mismo día, con la fecha si es de otro día', () => {
    expect(lastDataText(GEN, '2026-12-03T22:55:00Z')).toBe('a las 22:40'); // 23:55 en Madrid
    expect(lastDataText(GEN, NEXT_MORNING)).toBe('del jue 3 dic a las 22:40');
    expect(lastDataText(undefined, NEXT_MORNING)).toBeUndefined();
  });

  it('título y nota del marcador provisional', () => {
    const f = { stale: true, at: Date.parse(GEN) };
    expect(staleLiveTitle(f, NEXT_MORNING)).toBe('Sin actualizar: último dato del jue 3 dic a las 22:40. El marcador es provisional.');
    expect(provisionalScoreText(f, '2026-12-03T22:55:00Z')).toBe('Marcador provisional · último dato a las 22:40');
    expect(staleLiveTitle({ stale: true }, NEXT_MORNING)).toBe('Sin actualizar. El marcador es provisional.');
  });
});

describe('homeDays: la portada sigue el día de los DATOS', () => {
  it('datos de hoy: «Hoy» y «Mañana», sin aviso (comportamiento de siempre)', () => {
    const d = homeDays(GEN, REAL_TIME);
    expect(d.stale).toBe(false);
    expect(d.note).toBeUndefined();
    expect(d.today).toEqual({ title: 'Hoy', inline: 'hoy' });
    expect(d.tomorrow).toEqual({ title: 'Mañana', inline: 'mañana' });
    expect(d.day.getDate()).toBe(3);
  });

  it('al día siguiente: los de los datos son «Ayer», los del día siguiente «Hoy», con aviso ámbar', () => {
    const d = homeDays(GEN, NEXT_MORNING);
    expect(d.stale).toBe(true);
    expect(d.day.getDate()).toBe(3);
    expect(d.today).toEqual({ title: 'Ayer', inline: 'ayer' });
    expect(d.tomorrow).toEqual({ title: 'Hoy', inline: 'hoy' });
    expect(d.note).toBe('Datos del jue 3 dic: sin conexión o sin actualizar desde hace 11 h. Los estados y marcadores son los de entonces.');
  });

  it('días después: fechas explícitas, nunca «hoy»', () => {
    const d = homeDays(GEN, '2026-12-06T10:00:00Z');
    expect(d.today).toEqual({ title: 'Jue 3 dic', inline: 'el jue 3 dic' });
    expect(d.tomorrow).toEqual({ title: 'Vie 4 dic', inline: 'el vie 4 dic' });
    expect(d.note).toBe('Datos del jue 3 dic: sin conexión o sin actualizar desde hace 3 días. Los estados y marcadores son los de entonces.');
  });

  it('pasada la medianoche con datos de hace poco: no habla de «sin conexión»', () => {
    // 23:40 del jueves (Madrid) visto a las 00:10 del viernes
    expect(staleDayNote('2026-12-03T22:40:00Z', '2026-12-03T23:10:00Z')).toBe(
      'Datos del jue 3 dic (hace 30 min): todavía no se han actualizado para el nuevo día. Los estados y marcadores son los de entonces.',
    );
    expect(staleDayNote(GEN, REAL_TIME)).toBeUndefined();
  });

  it('la antigüedad del aviso es la de la última descarga de ESPN (como «Actualizado hace…»), el día el del build', () => {
    expect(staleDayNote('2026-12-03T22:44:00Z', '2026-12-03T23:01:00Z', '2026-12-03T13:53:00Z')).toBe(
      'Datos del jue 3 dic: sin conexión o sin actualizar desde hace 9 h. Los estados y marcadores son los de entonces.',
    );
    expect(homeDays(GEN, NEXT_MORNING, '2026-12-03T21:40:32Z').note).toContain('desde hace 11 h');
    // una descarga «posterior» al build no es creíble: se usa el build
    expect(staleDayNote(GEN, NEXT_MORNING, '2026-12-04T08:59:00Z')).toContain('desde hace 11 h');
    expect(homeDays(GEN, REAL_TIME, '2026-12-03T13:53:00Z').note).toBeUndefined();
  });

  it('reloj del dispositivo atrasado: lo dice en vez de «desde en 5 h»', () => {
    const d = homeDays('2026-12-04T09:00:00Z', '2026-12-03T20:00:00Z');
    expect(d.stale).toBe(true);
    expect(d.today.title).toBe('Mañana');
    expect(d.note).toBe('Datos del vie 4 dic: el reloj de este dispositivo va por detrás de la fecha de los datos.');
  });

  it('generatedAt inválido: sin cambios', () => {
    const d = homeDays('roto', NEXT_MORNING);
    expect(d.stale).toBe(false);
    expect(d.today.title).toBe('Hoy');
  });

  it('dayLabel', () => {
    const now = new Date('2026-12-04T09:00:00Z');
    expect(dayLabel(new Date(2026, 11, 5), now)).toEqual({ title: 'Mañana', inline: 'mañana' });
    expect(dayLabel(new Date(2026, 11, 8), now)).toEqual({ title: 'Mar 8 dic', inline: 'el mar 8 dic' });
  });

  it('titulares del pipeline: «Hoy …» pasa a la fecha de los datos solo si son de otro día', () => {
    const h = 'Hoy se disputan 26 partidos de 9 competiciones.';
    expect(rebaseHeadline(h, homeDays(GEN, REAL_TIME))).toBe(h);
    expect(rebaseHeadline(h, homeDays(GEN, NEXT_MORNING))).toBe('El jue 3 dic se disputan 26 partidos de 9 competiciones.');
    expect(rebaseHeadline('Hoy no hay partidos en las competiciones seguidas.', homeDays(GEN, NEXT_MORNING))).toBe(
      'El jue 3 dic no hay partidos en las competiciones seguidas.',
    );
    expect(rebaseHeadline('Partido destacado: hoy juega el Betis.', homeDays(GEN, NEXT_MORNING))).toBe('Partido destacado: hoy juega el Betis.');
  });
});

// ---------------------------------------------------------------------------
// Interfaz (render en servidor). Los .tsx se cargan en tiempo de ejecución: tsconfig.node.json no tiene JSX ni DOM.
// ---------------------------------------------------------------------------
type AnyComp = (p: Record<string, unknown>) => ReactElement | null;
const comps = (await import(path.join(ROOT, 'src/app/components/index.ts'))) as Record<string, AnyComp>;
const { StatusPill, MatchRow, MatchCard } = comps;
const { MatchHeader } = (await import(path.join(ROOT, 'src/app/pages/match/MatchHeader.tsx'))) as { MatchHeader: AnyComp };
const HomePage = ((await import(path.join(ROOT, 'src/app/pages/HomePage.tsx'))) as { default: AnyComp }).default;
// data.ts usa DOM (document, navigator): fuera del alcance de tsconfig.node.json, se carga en tiempo de ejecución
const { fetchJson, invalidateJson } = (await import(path.join(ROOT, 'src/app/lib/data.ts'))) as {
  fetchJson: (p: string) => Promise<unknown>;
  invalidateJson: (p?: string) => void;
};
const MatchPage = ((await import(path.join(ROOT, 'src/app/pages/match/MatchPage.tsx'))) as { default: AnyComp }).default;

const html = (el: ReactNode, url = '/') => renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [url] }, el));
const text = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const PULSE = 'animate-live-pulse';

const readMock = <T>(f: string): T => JSON.parse(fs.readFileSync(path.join(ROOT, 'public/mock-data', f), 'utf8')) as T;
const mockHome = readMock<HomeFile>('home.json');
const baseMatch = (): MatchSummary => structuredClone(mockHome.today.find((m) => m.prediction) ?? mockHome.popular[0]);
const liveMatch = (over: Partial<MatchSummary> = {}): MatchSummary => ({
  ...baseMatch(),
  status: 'live',
  statusDetail: "84'",
  date: KICK,
  score: { home: 0, away: 1 },
  ...over,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  invalidateJson();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  invalidateJson();
});

describe('StatusPill / MatchRow / MatchCard', () => {
  it('StatusPill con frescura envejecida: «Sin actualizar», sin minuto ni pulso', () => {
    vi.setSystemTime(NEXT_MORNING);
    const out = html(createElement(StatusPill, { status: 'live', detail: '84', date: KICK, freshness: { stale: true, at: Date.parse(GEN) } }));
    expect(text(out)).toContain('Sin actualizar');
    expect(out).toContain('último dato del jue 3 dic a las 22:40');
    expect(out).not.toContain(PULSE);
    expect(out).not.toContain("84'");
    expect(out).not.toContain('en vivo');
  });

  it('StatusPill sin frescura explícita la calcula con el saque y el reloj (filas de otras páginas)', () => {
    vi.setSystemTime(NEXT_MORNING);
    expect(text(html(createElement(StatusPill, { status: 'live', detail: '84', date: KICK })))).toContain('Sin actualizar');
    vi.setSystemTime(REAL_TIME);
    const fresh = html(createElement(StatusPill, { status: 'live', detail: '84', date: KICK }));
    expect(fresh).toContain(PULSE);
    expect(text(fresh)).toContain("84'");
    expect(text(fresh)).not.toContain('Sin actualizar');
  });

  it('MatchRow: en vivo fresco con pulso y minuto; envejecido con marcador provisional y sin fondo de directo', () => {
    vi.setSystemTime(REAL_TIME);
    const fresh = html(createElement(MatchRow, { match: liveMatch() }));
    expect(fresh).toContain(PULSE);
    expect(fresh).toContain('bg-live/[0.04]');
    expect(text(fresh)).toContain("84'");

    vi.setSystemTime(NEXT_MORNING);
    const stale = html(createElement(MatchRow, { match: liveMatch() }));
    expect(stale).not.toContain(PULSE);
    expect(stale).not.toContain('bg-live/[0.04]');
    expect(text(stale)).not.toContain("84'");
    expect(text(stale)).toContain('Sin actualizar');
    expect(stale).toMatch(/aria-label="[^"]*, 0-1\. Sin actualizar[^"]*El marcador es provisional\."/);
  });

  it('MatchRow: una lectura de ESPN reciente confirma el «en vivo» aunque pasen 3 h', () => {
    const now = Date.parse(KICK) + 3.5 * H;
    vi.setSystemTime(now);
    const live = { matchId: baseMatch().id, status: 'live', statusDetail: "120'", home: 1, away: 1, updatedAt: now - MIN };
    const out = html(createElement(MatchRow, { match: liveMatch(), live }));
    expect(out).toContain(PULSE);
    expect(text(out)).toContain("120'");
    expect(text(out)).not.toContain('Sin actualizar');
  });

  it('MatchCard: envejecido sin realce de directo y con «Marcador provisional»', () => {
    vi.setSystemTime(NEXT_MORNING);
    const out = html(createElement(MatchCard, { match: liveMatch() }));
    expect(out).not.toContain(PULSE);
    expect(out).not.toContain('border-live/40');
    expect(text(out)).toContain('Sin actualizar');
    expect(text(out)).toContain('Marcador provisional');
    vi.setSystemTime(REAL_TIME);
    const fresh = html(createElement(MatchCard, { match: liveMatch() }));
    expect(fresh).toContain('border-live/40');
    expect(text(fresh)).not.toContain('Marcador provisional');
  });
});

// ---------------------------------------------------------------------------
// Páginas completas con datos servidos por un fetch simulado
// ---------------------------------------------------------------------------
function serve(files: Record<string, unknown>) {
  vi.stubGlobal('fetch', async (url: string) => {
    const key = Object.keys(files).find((k) => String(url).endsWith(`/${k}`));
    if (!key) return new Response('no', { status: 404 });
    return new Response(JSON.stringify(files[key]), { status: 200, headers: { 'content-type': 'application/json' } });
  });
}

function fixtures() {
  const meta = readMock<MetaFile>('meta.json');
  meta.generatedAt = GEN;
  meta.dataUpdatedAt = GEN;
  for (const c of meta.competitions) delete c.dataUpdatedAt;
  const home = structuredClone(mockHome);
  home.generatedAt = GEN;
  const a = liveMatch({ id: '900001' });
  const b = liveMatch({ id: '900002', score: { home: 2, away: 2 }, statusDetail: "82'" });
  const c = { ...baseMatch(), id: '900003', status: 'scheduled' as const, date: '2026-12-03T22:30:00Z', score: undefined, statusDetail: undefined };
  home.today = [a, b, c];
  home.tomorrow = [{ ...c, id: '900004', date: '2026-12-04T19:00:00Z' }];
  home.popular = [a, c];
  home.highlights = ['Hoy se disputan 3 partidos de 1 competición.'];
  // los teasers fechados no interesan aquí
  delete home.daily;
  delete home.longshot;
  delete home.combo6;
  return { meta, home };
}

async function renderHome(now: string, files = fixtures()) {
  vi.setSystemTime(now);
  serve({ 'meta.json': files.meta, 'home.json': files.home });
  await fetchJson('meta.json');
  await fetchJson('home.json');
  return html(createElement(HomePage));
}

describe('portada con datos envejecidos', () => {
  it('con datos recientes: fecha de hoy, «2 en vivo», «hoy / mañana» y sin aviso (sin cambios)', async () => {
    const out = text(await renderHome(FRESH_TIME));
    expect(out).toContain('Jueves, 3 de diciembre');
    expect(out).toContain('2 en vivo');
    expect(out).toContain('3 partidos hoy y 1 partido mañana');
    expect(out).toContain('Titulares del día');
    expect(out).toContain('Hoy se disputan 3 partidos');
    expect(out).not.toContain('Datos del');
    expect(out).not.toContain('Sin actualizar');
  });

  it('a la mañana siguiente sin conexión: fecha de los datos, aviso, «ayer / hoy» y ningún «en vivo»', async () => {
    const raw = await renderHome(NEXT_MORNING);
    const out = text(raw);
    expect(out).toContain('Jueves, 3 de diciembre');
    expect(out).not.toContain('Viernes, 4 de diciembre');
    expect(out).toContain('Datos del jue 3 dic: sin conexión o sin actualizar desde hace 11 h.');
    expect(out).toContain('3 partidos ayer y 1 partido hoy');
    expect(out).toContain('Titulares del jue 3 dic');
    expect(out).toContain('El jue 3 dic se disputan 3 partidos');
    expect(out).not.toContain('Hoy se disputan');
    expect(out).not.toMatch(/\d+ en vivo/);
    expect(raw).not.toContain(PULSE);
    expect(out).not.toContain("84'");
    expect(out).toContain('Sin actualizar');
    expect(out).toContain('Marcador provisional · último dato del jue 3 dic a las 22:40');
    // pestañas de la agenda
    expect(raw).toMatch(/role="radio"[^>]*>(?:(?!<\/button>).)*Ayer/);
    expect(raw).not.toMatch(/role="radio"[^>]*>(?:(?!<\/button>).)*Mañana/);
  });

  it('a la hora real del hallazgo (46 min después de los datos, sin ESPN): ningún «en vivo», sin aviso de día', async () => {
    const raw = await renderHome(REAL_TIME);
    const out = text(raw);
    expect(out).toContain('Jueves, 3 de diciembre');
    expect(out).not.toMatch(/\d+ en vivo/);
    expect(raw).not.toContain(PULSE);
    expect(out).not.toContain("84'");
    expect(out).toContain('Sin actualizar');
    expect(out).toContain('Marcador provisional · último dato a las 22:40');
    expect(out).not.toContain('Datos del');
    expect(out).toContain('3 partidos hoy y 1 partido mañana');
  });

  it('mismo día: un dato reciente confirma el «en vivo» (aun con el saque hace más de 3 h); uno viejo, ninguno', async () => {
    const files = fixtures();
    files.home.today = [liveMatch({ id: '900001', date: '2026-12-03T11:00:00Z' }), liveMatch({ id: '900002', date: '2026-12-03T15:00:00Z' })];
    files.home.popular = [];
    files.home.generatedAt = files.meta.generatedAt = files.meta.dataUpdatedAt = '2026-12-03T15:55:00Z';
    let out = text(await renderHome('2026-12-03T16:00:00Z', files));
    expect(out).toContain('2 en vivo');
    expect(out).not.toContain('Sin actualizar');
    invalidateJson();
    files.home.generatedAt = files.meta.generatedAt = files.meta.dataUpdatedAt = '2026-12-03T11:30:00Z';
    out = text(await renderHome('2026-12-03T16:00:00Z', files));
    expect(out).not.toMatch(/\d+ en vivo/);
    expect(out).toContain('Sin actualizar');
    expect(out).not.toContain('Datos del');
    expect(out).toContain('2 partidos hoy y 1 partido mañana');
  });
});

describe('página del partido', () => {
  const ID = '900010';
  function matchFile(): MatchFile {
    const dir = path.join(ROOT, 'public/mock-data/matches');
    const f = fs.readdirSync(dir).find((x) => x.endsWith('.json'))!;
    const file = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as MatchFile;
    file.generatedAt = GEN;
    file.match = { ...file.match, id: ID, status: 'live', statusDetail: "84'", date: KICK, score: { home: 0, away: 1 } };
    return file;
  }

  async function renderMatch(now: string) {
    vi.setSystemTime(now);
    const meta = fixtures().meta;
    serve({ 'meta.json': meta, [`matches/${ID}.json`]: matchFile() });
    await fetchJson('meta.json');
    await fetchJson(`matches/${ID}.json`);
    return html(createElement(Routes, null, createElement(Route, { path: '/m/:matchId', element: createElement(MatchPage) })), `/m/${ID}`);
  }

  it('cabecera: en vivo con datos recientes; «Sin actualizar» y marcador provisional a la hora real y al día siguiente', async () => {
    const fresh = await renderMatch(FRESH_TIME);
    expect(fresh).toContain(PULSE);
    expect(text(fresh)).toContain("84'");
    expect(text(fresh)).not.toContain('Marcador provisional');

    const real = await renderMatch(REAL_TIME);
    expect(real).not.toContain(PULSE);
    expect(text(real)).not.toContain("84'");
    expect(text(real)).toContain('Marcador provisional · último dato a las 22:40');
    expect(real).toContain('aria-label="Marcador provisional:');

    const stale = await renderMatch(NEXT_MORNING);
    expect(stale).not.toContain(PULSE);
    expect(text(stale)).not.toContain("84'");
    expect(text(stale)).toContain('Sin actualizar');
    expect(text(stale)).toContain('Marcador provisional · último dato del jue 3 dic a las 22:40');
    expect(stale).toContain('aria-label="Marcador provisional:');
  });

  it('pie: «los datos se actualizan aproximadamente cada hora»', async () => {
    const out = text(await renderMatch(REAL_TIME));
    expect(out).toContain('los datos se actualizan aproximadamente cada hora.');
    expect(out).not.toMatch(/cada d[ií]a|a diario/);
  });

  it('MatchHeader sin frescura (otras páginas) se comporta como antes', () => {
    vi.setSystemTime(REAL_TIME);
    const out = html(createElement(MatchHeader, { file: matchFile(), match: matchFile().match }));
    expect(out).toContain(PULSE);
  });

  it('el texto de «Partido sin análisis» ya no promete análisis «cada día»', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/app/pages/match/MatchPage.tsx'), 'utf8');
    expect(src).not.toMatch(/(?:genera|actualiza)\w*\s+cada d[ií]a/);
    expect(src).toContain('Los análisis completos se generan en cada');
    expect(src.replace(/\s+/g, ' ')).toContain('actualización (aproximadamente cada hora) para los partidos de los próximos días');
  });
});
