/**
 * Integración del «en vivo» envejecido (src/app/lib/staleness.ts) en las vistas que no eran de su responsable:
 *  - MatchPredictionRow (pestaña Partidos de la competición): «Sin actualizar», sin fondo de directo, marcador provisional.
 *  - Página de la competición: «En juego» solo con los realmente en vivo; los envejecidos, aparte en «Sin actualizar».
 *  - Calendario: «N en vivo» no cuenta los envejecidos.
 *  - Indicador «Actualizado hace…»: ámbar a partir de DATA_FRESH_HOURS (3 h), coherente con la cadencia ~horaria.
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
import type { CompetitionFile, HomeFile, MatchSummary, MetaFile } from '../../src/types/data';

const ROOT = path.resolve(__dirname, '../..');
const H = 3_600_000;
const MIN = 60_000;

afterAll(() => {
  if (PREV_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = PREV_TZ;
});

/** Datos generados el jue 3 dic a las 22:40 (Madrid); los «en vivo» empezaron a las 21:00. */
const GEN = '2026-12-03T21:40:47Z';
const KICK = '2026-12-03T20:00:00Z';
const FRESH_TIME = '2026-12-03T21:50:00Z'; // 9 min después de los datos: el «en vivo» se cree
const REAL_TIME = '2026-12-03T22:26:00Z'; // 46 min después: sin dato reciente ni lectura de ESPN
const NEXT_MORNING = '2026-12-04T09:00:00Z';

type AnyComp = (p: Record<string, unknown>) => ReactElement | null;
// .tsx en tiempo de ejecución: tsconfig.node.json (que compila tests/) no tiene JSX ni DOM
const imp = async <T>(f: string) => (await import(path.join(ROOT, f))) as T;
const { MatchPredictionRow } = await imp<{ MatchPredictionRow: AnyComp }>('src/app/pages/competition/MatchPredictionRow.tsx');
const { OverviewTab, staleLiveDescription } = await imp<{ OverviewTab: AnyComp; staleLiveDescription: (n: number) => string }>(
  'src/app/pages/competition/tabs/OverviewTab.tsx',
);
const { MatchesTab } = await imp<{ MatchesTab: AnyComp }>('src/app/pages/competition/tabs/MatchesTab.tsx');
const CompetitionPage = (await imp<{ default: AnyComp }>('src/app/pages/competition/CompetitionPage.tsx')).default;
const CalendarPage = (await imp<{ default: AnyComp }>('src/app/pages/CalendarPage.tsx')).default;
const { UpdatedIndicator, DATA_FRESH_HOURS } = await imp<{ UpdatedIndicator: AnyComp; DATA_FRESH_HOURS: number }>('src/app/layout/Brand.tsx');
const { fetchJson, invalidateJson } = await imp<{ fetchJson: (p: string) => Promise<unknown>; invalidateJson: (p?: string) => void }>('src/app/lib/data.ts');

const html = (el: ReactNode, url = '/') => renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [url] }, el));
const text = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const PULSE = 'animate-live-pulse';
const LIVE_TINT = 'bg-live/[0.04]';

const readMock = <T>(f: string): T => JSON.parse(fs.readFileSync(path.join(ROOT, 'public/mock-data', f), 'utf8')) as T;
const mockComp = readMock<CompetitionFile>('competitions/laliga.json');
const COMP = mockComp.meta.id;
const baseMatch = (): MatchSummary => structuredClone(mockComp.upcoming.find((m) => m.prediction) ?? mockComp.upcoming[0]);
const liveMatch = (over: Partial<MatchSummary> = {}): MatchSummary => ({
  ...baseMatch(),
  status: 'live',
  statusDetail: "84'",
  date: KICK,
  score: { home: 0, away: 1 },
  ...over,
});

function serve(files: Record<string, unknown>) {
  vi.stubGlobal('fetch', async (url: string) => {
    const key = Object.keys(files).find((k) => String(url).endsWith(`/${k}`));
    if (!key) return new Response('no', { status: 404 });
    return new Response(JSON.stringify(files[key]), { status: 200, headers: { 'content-type': 'application/json' } });
  });
}

function metaAt(at: string): MetaFile {
  const meta = readMock<MetaFile>('meta.json');
  meta.generatedAt = at;
  meta.dataUpdatedAt = at;
  for (const c of meta.competitions) delete c.dataUpdatedAt;
  return meta;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  invalidateJson();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  invalidateJson();
});

describe('MatchPredictionRow con «en vivo» envejecido', () => {
  it('a la hora real: en vivo con pulso, minuto y fondo de directo', () => {
    vi.setSystemTime(REAL_TIME);
    const out = html(createElement(MatchPredictionRow, { match: liveMatch() }));
    expect(out).toContain(PULSE);
    expect(out).toContain(LIVE_TINT);
    expect(text(out)).toContain("84'");
    expect(text(out)).not.toContain('Sin actualizar');
  });

  it('a la mañana siguiente: «Sin actualizar», sin pulso ni fondo, marcador gris y provisional en aria-label', () => {
    vi.setSystemTime(NEXT_MORNING);
    const out = html(createElement(MatchPredictionRow, { match: liveMatch() }));
    expect(out).not.toContain(PULSE);
    expect(out).not.toContain(LIVE_TINT);
    expect(text(out)).not.toContain("84'");
    expect(text(out)).toContain('Sin actualizar');
    expect(out).toMatch(/aria-label="[^"]*, 0-1\. Sin actualizar[^"]*El marcador es provisional\.: ver análisis"/);
    expect(out).toMatch(/title="Sin actualizar[^"]*provisional\."/);
    expect(out).toContain('text-ink-3">1</span>');
  });

  it('una lectura de ESPN reciente mantiene el «en vivo» aunque pasen 3 h (prórroga)', () => {
    const now = Date.parse(KICK) + 3.5 * H;
    vi.setSystemTime(now);
    const live = { matchId: baseMatch().id, status: 'live', statusDetail: "120'", home: 1, away: 1, updatedAt: now - MIN };
    const out = html(createElement(MatchPredictionRow, { match: liveMatch(), live }));
    expect(out).toContain(PULSE);
    expect(out).toContain(LIVE_TINT);
    expect(text(out)).toContain("120'");
    expect(text(out)).not.toContain('Sin actualizar');
  });

  it('partidos programados o terminados no cambian', () => {
    vi.setSystemTime(NEXT_MORNING);
    const sched = html(createElement(MatchPredictionRow, { match: { ...baseMatch(), status: 'scheduled', score: undefined } }));
    expect(text(sched)).not.toContain('Sin actualizar');
    const fin = html(createElement(MatchPredictionRow, { match: liveMatch({ status: 'finished', statusDetail: 'Final' }) }));
    expect(text(fin)).not.toContain('Sin actualizar');
    expect(text(fin)).toContain('Final');
  });
});

describe('pestañas de la competición: «En juego» y «Sin actualizar» por separado', () => {
  const data = (): CompetitionFile => ({ ...structuredClone(mockComp), generatedAt: GEN });

  it('staleLiveDescription concuerda en número', () => {
    expect(staleLiveDescription(1)).toMatch(/^Figuraba en juego en el último dato, de hace más de 15 minutos, .*: su marcador es provisional/);
    expect(staleLiveDescription(2)).toMatch(/^Figuraban en juego en el último dato, de hace más de 15 minutos, .*: sus marcadores son provisionales/);
    expect(staleLiveDescription(2)).not.toContain('3 horas');
  });

  it('Resumen: sin envejecidos no hay sección «Sin actualizar»; con ellos, aparte de «En juego»', () => {
    vi.setSystemTime(NEXT_MORNING);
    const noStale = text(html(createElement(OverviewTab, { data: data(), live: [], liveScores: {}, goTo: () => {} })));
    expect(noStale).not.toContain('Sin actualizar');
    expect(noStale).not.toContain('En juego');

    const out = html(createElement(OverviewTab, { data: data(), live: [], stale: [liveMatch({ id: '900001' })], liveScores: {}, goTo: () => {} }));
    expect(out).toContain('id="comp-stale"');
    expect(out).not.toContain('id="comp-live"');
    expect(text(out)).toContain(staleLiveDescription(1));
    expect(text(out)).toContain('Marcador provisional');
    expect(out).not.toContain(PULSE);
  });

  it('Partidos: «Sin actualizar» con sus filas y sin duplicarlos en «Próximos partidos»', () => {
    vi.setSystemTime(NEXT_MORNING);
    const d = data();
    const stale = { ...d.upcoming[0], status: 'live' as const, statusDetail: "84'", date: KICK, score: { home: 0, away: 1 } };
    const out = html(createElement(MatchesTab, { data: d, live: [], stale: [stale], liveScores: {} }));
    expect(out).toContain('id="m-stale"');
    expect(out).not.toContain('id="m-live"');
    expect(text(out)).toContain('Sin actualizar');
    // una sola fila enlaza a ese partido (la de «Sin actualizar»), no otra más en «Próximos partidos»
    expect(out.split(`href="/m/${stale.id}"`).length - 1).toBe(1);
    expect(out.split('id="m-upcoming"')[0]).toContain(`href="/m/${stale.id}"`);
  });

  async function renderComp(now: string, comp: CompetitionFile, metaTime = GEN) {
    vi.setSystemTime(now);
    serve({ 'meta.json': metaAt(metaTime), [`competitions/${COMP}.json`]: comp });
    await fetchJson('meta.json');
    await fetchJson(`competitions/${COMP}.json`);
    return html(createElement(Routes, null, createElement(Route, { path: '/c/:compId', element: createElement(CompetitionPage) })), `/c/${COMP}`);
  }

  function compWithLive(): CompetitionFile {
    const d = data();
    d.live = [liveMatch({ id: '900001' }), liveMatch({ id: '900002', date: '2026-12-03T21:30:00Z', statusDetail: "12'" })];
    return d;
  }

  it('página completa con datos recientes: los dos en «En juego», sin «Sin actualizar»', async () => {
    const out = await renderComp(FRESH_TIME, compWithLive());
    expect(out).toContain('id="comp-live"');
    expect(out).not.toContain('id="comp-stale"');
    expect(out.match(new RegExp(PULSE, 'g'))?.length).toBeGreaterThanOrEqual(2);
  });

  it('a la hora real, 46 min después de los datos: los dos a «Sin actualizar», aunque ninguno lleve 3 h', async () => {
    const out = await renderComp(REAL_TIME, compWithLive());
    expect(out).not.toContain('id="comp-live"');
    expect(out).toContain('id="comp-stale"');
    expect(text(out)).toContain(staleLiveDescription(2));
    expect(out).not.toContain(PULSE);
  });

  it('un dato reciente confirma el «en vivo» aunque el saque fuera hace más de 3 h (prórroga)', async () => {
    // 00:45 en Madrid con datos de las 00:40: el de las 21:00 lleva 3 h 45 min, el de las 22:30, 2 h 15 min
    const out = await renderComp('2026-12-03T23:45:00Z', compWithLive(), '2026-12-03T23:40:00Z');
    expect(out).toContain('id="comp-live"');
    expect(out).not.toContain('id="comp-stale"');
    expect(text(out)).toContain("12'");
    expect(text(out)).toContain("84'");
  });

  it('a la mañana siguiente: ningún «En juego», los dos «Sin actualizar»', async () => {
    const out = await renderComp(NEXT_MORNING, compWithLive());
    expect(out).not.toContain('id="comp-live"');
    expect(out).toContain('id="comp-stale"');
    expect(text(out)).toContain(staleLiveDescription(2));
    expect(out).not.toContain(PULSE);
  });
});

describe('calendario: «N en vivo» sin los envejecidos', () => {
  it('mismo día con datos de hace 4 h 30: ninguno cuenta (ni el empezado hace 1 h)', async () => {
    const at = '2026-12-03T11:30:00Z';
    const meta = metaAt(at);
    const home = readMock<HomeFile>('home.json');
    home.generatedAt = at;
    home.today = [liveMatch({ id: '900001', date: '2026-12-03T11:00:00Z' }), liveMatch({ id: '900002', date: '2026-12-03T15:00:00Z' })];
    home.tomorrow = [];
    vi.setSystemTime('2026-12-03T16:00:00Z');
    serve({ 'meta.json': meta, 'home.json': home });
    await fetchJson('meta.json');
    await fetchJson('home.json');
    const out = text(html(createElement(CalendarPage), '/partidos'));
    expect(out).not.toMatch(/[12] en vivo/);
    expect(out).toContain('Sin actualizar');
  });

  it('con datos recientes los dos cuentan', async () => {
    const meta = metaAt(GEN);
    const home = readMock<HomeFile>('home.json');
    home.generatedAt = GEN;
    home.today = [liveMatch({ id: '900001' }), liveMatch({ id: '900002', date: '2026-12-03T21:30:00Z' })];
    home.tomorrow = [];
    vi.setSystemTime(FRESH_TIME);
    serve({ 'meta.json': meta, 'home.json': home });
    await fetchJson('meta.json');
    await fetchJson('home.json');
    const out = text(html(createElement(CalendarPage), '/partidos'));
    expect(out).toContain('2 en vivo');
    expect(out).not.toContain('Sin actualizar');
  });
});

describe('indicador «Actualizado hace…»: ámbar a partir de 3 h (cadencia ~horaria)', () => {
  async function renderIndicator(now: number) {
    vi.setSystemTime(now);
    serve({ 'meta.json': metaAt(GEN) });
    await fetchJson('meta.json');
    return html(createElement(UpdatedIndicator));
  }

  it('umbral de 3 h', () => {
    expect(DATA_FRESH_HOURS).toBe(3);
  });

  it('con datos de hace 1 h: verde, «Actualizado hace 1 h»', async () => {
    const out = await renderIndicator(Date.parse(GEN) + H);
    expect(out).toContain('bg-pos');
    expect(out).not.toContain('bg-warn');
    expect(text(out)).toContain('Actualizado');
  });

  it('con datos de hace 4 h o de ayer (versión portátil sin conexión): ámbar, «Datos de …»', async () => {
    for (const age of [4 * H, 11 * H]) {
      const out = await renderIndicator(Date.parse(GEN) + age);
      expect(out).toContain('bg-warn');
      expect(out).not.toContain('animate-ping');
      expect(text(out)).toContain('Datos de');
      expect(text(out)).not.toContain('Actualizado');
    }
  });
});
