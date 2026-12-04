/**
 * Casos compartidos de la portada fuera de Europe/Madrid (home-days-*.test.ts, uno por zona horaria: el TZ del proceso se
 * fija antes de formatear ninguna fecha y los formateadores de lib/format se cachean, así que cada zona va en su archivo).
 *
 * El pipeline arma home.today / home.tomorrow con el día de Europe/Madrid del build (pipeline/publish/root.ts,
 * HOME_TIMEZONE). Datos del caso reproducido: build del jue 3 dic a las 23:10:47 UTC (las 00:10 del vie 4 en Madrid),
 * home.today = 15 partidos del vie 4 en Madrid (el primero, Alavés–Espanyol, a las 21:00 de Madrid = 20:00 UTC; uno
 * sudamericano a la 01:30 de Madrid) y home.tomorrow = los del sáb 5.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { vi } from 'vitest';
import type { HomeFile, MatchSummary, MetaFile } from '../../src/types/data';

const ROOT = path.resolve(__dirname, '../..');

/** Build del caso reproducido (las 00:10 del vie 4 en Madrid). */
export const SHIPPED_GEN = '2026-12-03T23:10:47Z';

/** Saques (UTC) de los 15 partidos del vie 4 en Madrid: 14 entre las 12:00 y las 21:00 de Madrid y uno a la 01:30. */
export const TODAY_KICKOFFS = [
  '2026-12-04T00:30:00Z',
  ...['11:00', '13:00', '13:00', '15:15', '15:15', '17:30', '17:30', '17:30', '19:45', '19:45', '19:45', '19:45', '20:00'].map((h) => `2026-12-04T${h}:00Z`),
  '2026-12-04T20:00:00Z',
];
/** Saques (UTC) de los partidos del sáb 5 en Madrid. */
export const TOMORROW_KICKOFFS = ['2026-12-05T01:00:00Z', '2026-12-05T12:00:00Z', '2026-12-05T14:15:00Z', '2026-12-05T17:30:00Z', '2026-12-05T20:00:00Z'];

type AnyComp = (p: Record<string, unknown>) => ReactElement | null;

export interface HomeHarness {
  HomePage: AnyComp;
  fetchJson: (p: string) => Promise<unknown>;
  invalidateJson: (p?: string) => void;
}

/** Carga la portada y la caché de datos (los .tsx en tiempo de ejecución: tsconfig.node.json no tiene JSX ni DOM). */
export async function loadHome(): Promise<HomeHarness> {
  const HomePage = ((await import(path.join(ROOT, 'src/app/pages/HomePage.tsx'))) as { default: AnyComp }).default;
  const data = (await import(path.join(ROOT, 'src/app/lib/data.ts'))) as Pick<HomeHarness, 'fetchJson' | 'invalidateJson'>;
  return { HomePage, fetchJson: data.fetchJson, invalidateJson: data.invalidateJson };
}

const readMock = <T>(f: string): T => JSON.parse(fs.readFileSync(path.join(ROOT, 'public/mock-data', f), 'utf8')) as T;

/** Portada con los saques dados (todos programados), generada en `gen`. `withDaily`: con el avance de «Pronósticos del día». */
export function homeFixture(gen: string, today: readonly string[] = TODAY_KICKOFFS, tomorrow: readonly string[] = TOMORROW_KICKOFFS, withDaily = false) {
  const meta = readMock<MetaFile>('meta.json');
  meta.generatedAt = gen;
  meta.dataUpdatedAt = gen;
  for (const c of meta.competitions) delete c.dataUpdatedAt;
  const home = readMock<HomeFile>('home.json');
  const base = structuredClone(home.today.find((m) => m.prediction) ?? home.popular[0]);
  const match = (id: string, date: string): MatchSummary => ({ ...structuredClone(base), id, date, status: 'scheduled', score: undefined, statusDetail: undefined });
  home.generatedAt = gen;
  home.today = today.map((d, i) => match(String(910000 + i), d));
  home.tomorrow = tomorrow.map((d, i) => match(String(920000 + i), d));
  home.popular = [];
  home.recent = [];
  home.highlights = [`Hoy se disputan ${today.length} partidos de 9 competiciones.`];
  const daily = home.daily;
  delete home.daily;
  delete home.longshot;
  delete home.combo6;
  if (withDaily && daily) {
    // pronósticos del vie 4 de Madrid, con sus partidos a las horas de home.today
    home.daily = { ...daily, date: '2026-12-04', top: daily.top.map((t, i) => ({ ...t, match: { ...t.match, date: today[(i + 1) % today.length] } })) };
  }
  return { meta, home };
}

export const text = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

/** Pestañas de la agenda («Hoy 15», «Mañana 5»…), en orden. */
export function agendaTabs(raw: string): string[] {
  return [...raw.matchAll(/role="radio"[^>]*>((?:(?!<\/button>).)*)<\/button>/g)].map((m) => text(m[1]).trim());
}

/** Principio del avance «Pronósticos del día» (su antetítulo: «Hoy · vie 4 dic»). */
export function dailyEyebrow(raw: string): string {
  const at = raw.indexOf('id="pronosticos-del-dia"');
  return at < 0 ? '' : text(raw.slice(raw.lastIndexOf('<', at))).trim().slice(0, 60);
}

/** Renderiza la portada con el reloj en `now` y los archivos servidos por un fetch simulado. */
export async function renderHome(h: HomeHarness, now: string, files: ReturnType<typeof homeFixture>): Promise<string> {
  vi.setSystemTime(now);
  h.invalidateJson();
  vi.stubGlobal('fetch', async (url: string) => {
    const body = String(url).endsWith('/meta.json') ? files.meta : String(url).endsWith('/home.json') ? files.home : undefined;
    return body ? new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }) : new Response('no', { status: 404 });
  });
  await h.fetchJson('meta.json');
  await h.fetchJson('home.json');
  return renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: ['/'] }, createElement(h.HomePage) as ReactNode));
}
