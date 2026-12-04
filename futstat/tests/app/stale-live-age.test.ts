/**
 * «En vivo» con datos viejos de MENOS de 3 h desde el saque (hallazgo: la versión portátil abierta 1 h 15 min después de
 * los datos seguía con «7 EN VIVO», minutos congelados y pulso; en Los Ángeles, 2 h después, «1 EN VIVO» y «37'» en la
 * cabecera del partido). Regla nueva (lib/staleness isStaleLive): sin un dato de los últimos 15 min (o una primera
 * consulta a ESPN en curso) no se muestra en vivo, aunque no hayan pasado 3 h del saque.
 *
 * Corre en America/Los_Angeles con un reloj fijo.
 */
const PREV_TZ = process.env.TZ;
process.env.TZ = 'America/Los_Angeles';

import fs from 'node:fs';
import path from 'node:path';
import { createElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HomeFile, MatchFile, MatchSummary, MetaFile } from '../../src/types/data';
import { LIVE_CONFIRMED_MS, isLiveAwaiting, isStaleLive, setLiveAwaiting } from '../../src/app/lib/staleness';

const ROOT = path.resolve(__dirname, '../..');
afterAll(() => {
  if (PREV_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = PREV_TZ;
});

/** Variante del integrador: datos de las 21:40:47 UTC con 7 partidos en vivo (seis de las 20:00 y uno de las 21:00). */
const GEN = '2026-12-03T21:40:47Z';
const KICK_20 = '2026-12-03T20:00:00Z';
const KICK_21 = '2026-12-03T21:00:00Z';
const MINUTES = ["82'", "84'", "80'", "82'", "82'", "80'"];

type AnyComp = (p: Record<string, unknown>) => ReactElement | null;
const HomePage = ((await import(path.join(ROOT, 'src/app/pages/HomePage.tsx'))) as { default: AnyComp }).default;
const MatchPage = ((await import(path.join(ROOT, 'src/app/pages/match/MatchPage.tsx'))) as { default: AnyComp }).default;
const { fetchJson, invalidateJson } = (await import(path.join(ROOT, 'src/app/lib/data.ts'))) as {
  fetchJson: (p: string) => Promise<unknown>;
  invalidateJson: (p?: string) => void;
};

const readMock = <T>(f: string): T => JSON.parse(fs.readFileSync(path.join(ROOT, 'public/mock-data', f), 'utf8')) as T;
const html = (el: ReactNode, url = '/') => renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [url] }, el));
const text = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const PULSE = 'animate-live-pulse';

const mockHome = readMock<HomeFile>('home.json');
const base = (): MatchSummary => structuredClone(mockHome.today.find((m) => m.prediction) ?? mockHome.popular[0]);
const live = (id: string, date: string, minute: string): MatchSummary => ({ ...base(), id, status: 'live', date, statusDetail: minute, score: { home: 0, away: 1 } });
const COQUIMBO = '900107';

function files() {
  const meta = readMock<MetaFile>('meta.json');
  meta.generatedAt = meta.dataUpdatedAt = GEN;
  for (const c of meta.competitions) delete c.dataUpdatedAt;
  const home = structuredClone(mockHome);
  home.generatedAt = GEN;
  home.today = [...MINUTES.map((m, i) => live(String(900100 + i), KICK_20, m)), live(COQUIMBO, KICK_21, "37'")];
  home.tomorrow = [];
  home.popular = [];
  home.highlights = [];
  delete home.daily;
  delete home.longshot;
  delete home.combo6;
  return { meta, home };
}

function serve(map: Record<string, unknown>) {
  vi.stubGlobal('fetch', async (url: string) => {
    const key = Object.keys(map).find((k) => String(url).endsWith(`/${k}`));
    return key ? new Response(JSON.stringify(map[key]), { status: 200, headers: { 'content-type': 'application/json' } }) : new Response('no', { status: 404 });
  });
}

async function renderHome(now: string) {
  vi.setSystemTime(now);
  const f = files();
  serve({ 'meta.json': f.meta, 'home.json': f.home });
  await fetchJson('meta.json');
  await fetchJson('home.json');
  return html(createElement(HomePage));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  invalidateJson();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  invalidateJson();
  setLiveAwaiting([...MINUTES.keys()].map((i) => String(900100 + i)).concat(COQUIMBO), false);
});

describe('isStaleLive: la antigüedad del último dato manda (no solo las 3 h desde el saque)', () => {
  it('1 h 15 min después de los datos, a 55 min del saque: envejecido', () => {
    const m = { status: 'live' as const, date: KICK_21 };
    expect(isStaleLive(m, '2026-12-03T22:55:00Z', GEN)).toBe(true);
    expect(isStaleLive(m, Date.parse(GEN) + LIVE_CONFIRMED_MS - 1, GEN)).toBe(false);
    expect(isStaleLive(m, Date.parse(GEN) + LIVE_CONFIRMED_MS, GEN)).toBe(true);
  });

  it('con la primera consulta a ESPN en curso no se da por envejecido (sin parpadeo al abrir con ESPN funcionando)', () => {
    const m = { id: COQUIMBO, status: 'live' as const, date: KICK_21 };
    setLiveAwaiting([COQUIMBO], true);
    expect(isLiveAwaiting(COQUIMBO)).toBe(true);
    expect(isStaleLive(m, '2026-12-03T22:55:00Z', GEN)).toBe(false);
    setLiveAwaiting([COQUIMBO], false);
    expect(isLiveAwaiting(COQUIMBO)).toBe(false);
    expect(isStaleLive(m, '2026-12-03T22:55:00Z', GEN)).toBe(true);
    expect(isLiveAwaiting(undefined)).toBe(false);
  });
});

describe('portada (versión portátil sin conexión, Los Ángeles)', () => {
  it('22:26 y 22:55 UTC: ningún «N en vivo», sin pulso ni minutos congelados; «Sin actualizar» con la hora del dato', async () => {
    for (const now of ['2026-12-03T22:26:00Z', '2026-12-03T22:55:00Z']) {
      invalidateJson();
      const raw = await renderHome(now);
      const out = text(raw);
      expect(out).not.toMatch(/\d+ en vivo/);
      expect(raw).not.toContain(PULSE);
      for (const m of [...MINUTES, "37'"]) expect(out).not.toContain(m);
      expect(raw.match(/data-stale-live=""/g)?.length).toBe(7);
      expect(out).toContain('último dato a las 13:40'); // 21:40 UTC en Los Ángeles
    }
  });

  it("2 h después (23:40:47 UTC): Coquimbo ya no figura «1 EN VIVO» con «37'»", async () => {
    const out = text(await renderHome('2026-12-03T23:40:47Z'));
    expect(out).not.toContain('1 en vivo');
    expect(out).not.toContain("37'");
  });

  it('mientras la primera consulta a ESPN está en curso, el «en vivo» de los datos se mantiene', async () => {
    setLiveAwaiting([...MINUTES.keys()].map((i) => String(900100 + i)).concat(COQUIMBO), true);
    const raw = await renderHome('2026-12-03T22:26:00Z');
    expect(text(raw)).toContain('7 en vivo');
    expect(raw).toContain(PULSE);
  });
});

describe('cabecera del partido (Los Ángeles, 2 h después de los datos)', () => {
  it("Coquimbo: sin «37'» pulsante, «Sin actualizar» y marcador provisional", async () => {
    const dir = path.join(ROOT, 'public/mock-data/matches');
    const file = JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir).find((x) => x.endsWith('.json'))!), 'utf8')) as MatchFile;
    file.generatedAt = GEN;
    file.match = { ...file.match, id: COQUIMBO, status: 'live', statusDetail: "37'", date: KICK_21, score: { home: 0, away: 1 } };
    vi.setSystemTime('2026-12-03T23:40:47Z');
    serve({ 'meta.json': files().meta, [`matches/${COQUIMBO}.json`]: file });
    await fetchJson('meta.json');
    await fetchJson(`matches/${COQUIMBO}.json`);
    const out = html(createElement(Routes, null, createElement(Route, { path: '/m/:matchId', element: createElement(MatchPage) })), `/m/${COQUIMBO}`);
    expect(out).not.toContain(PULSE);
    expect(text(out)).not.toContain("37'");
    expect(text(out)).toContain('Sin actualizar');
    expect(out).toContain('aria-label="Marcador provisional:');
    expect(text(out)).toContain('Marcador provisional · último dato a las 13:40');
  });
});
