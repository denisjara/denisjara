/**
 * Textos de la segunda revisión del despliegue:
 *  - /aprendizaje: la frase de estado ya viene formateada en español; volver a pasarla por localizeDecimals convertía
 *    los miles en decimales («1.148 predicciones» → «1,148 predicciones»).
 *  - Competición (Resumen / Partidos): «El modelo acertó 1 de 1 pronóstico 1X2» (antes «1 de 1 pronósticos»).
 *  - /combinada-6, historial: el título de cada pata con coma decimal («Más de 23,5 tiros», antes «23.5»).
 *  - Rachas de equipo y de la pestaña Forma en español con coma («Más de 2,5 goles en 6 de 6», antes «Over 2.5 en 6 de 6»),
 *    también las de archivos publicados antes del cambio.
 *  - README: el contrato de learning.json documenta updates.recordedSince.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import type { Combo6Combo, Combo6File, LearningFile, MatchFile, MatchSummary, TeamFile } from '../../src/types/data';
import { localizeStreak, normalizeDataFile } from '../../src/app/lib/sanitize';
import { learningHeadline } from '../../src/app/lib/learning';
import { localizeDecimals } from '../../src/app/lib/picks';

const ROOT = path.resolve(__dirname, '../..');
type AnyComp = (p: Record<string, unknown>) => ReactElement | null;
const imp = async <T>(f: string) => (await import(path.join(ROOT, f))) as T;
const { StatusHero } = await imp<{ StatusHero: AnyComp }>('src/app/pages/learning/parts.tsx');
const { HitSummary } = await imp<{ HitSummary: AnyComp }>('src/app/pages/competition/shared.tsx');
const { HistoryBlock } = await imp<{ HistoryBlock: AnyComp }>('src/app/pages/combo6/parts.tsx');
const { FormBlock } = await imp<{ FormBlock: AnyComp }>('src/app/pages/team/parts.tsx');
const { FormTab } = await imp<{ FormTab: AnyComp }>('src/app/pages/match/FormTab.tsx');

const html = (el: ReactNode) => renderToStaticMarkup(createElement(MemoryRouter, null, el));
const text = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const readMock = <T>(f: string): T => JSON.parse(fs.readFileSync(path.join(ROOT, 'public/mock-data', f), 'utf8')) as T;

describe('/aprendizaje: la frase de estado conserva los miles', () => {
  const NOW = Date.parse('2026-12-03T22:00:00Z');

  it('sin liquidados: «1.148 predicciones guardadas», nunca «1,148»', () => {
    const f = readMock<LearningFile>('learning.json');
    f.live = { ...f.live, settled: 0, pending: 1148, records: 1148, voided: 0, since: '2026-12-03T15:34:31Z' };
    const out = text(html(createElement(StatusHero, { file: normalizeDataFile('learning.json', f) as LearningFile, now: NOW })));
    expect(out).toContain('1.148 predicciones guardadas antes del partido esperan su resultado');
    expect(out).not.toContain('1,148');
  });

  it('con liquidados: «1.240 partidos» y «en los 1.160 con cuota» (los porcentajes siguen con coma)', () => {
    const f = readMock<LearningFile>('learning.json');
    f.live.weeks = f.live.weeks.map((w) => ({ ...w, n: 310, market: w.market ? { ...w.market, n: 290 } : { n: 290, accuracy: 0.5, modelAccuracy: 0.5, rps: 0.2, modelRps: 0.2 } }));
    const file = normalizeDataFile('learning.json', f) as LearningFile;
    const sentence = learningHeadline(file).sentence;
    expect(sentence).toMatch(/1\.240 partidos/);
    expect(localizeDecimals(sentence)).toMatch(/1,240 partidos/); // por qué no se puede volver a localizar
    const out = text(html(createElement(StatusHero, { file, now: NOW })));
    expect(out).toContain('1.240 partidos');
    expect(out).toContain('en los 1.160 con cuota');
    expect(out).not.toMatch(/1,240|1,160/);
    expect(out).toMatch(/acierto 1X2 \d+,\d%/);
  });
});

describe('competición: «El modelo acertó X de N pronóstico(s) 1X2»', () => {
  const result = readMock<{ results: MatchSummary[] }>('competitions/laliga.json').results[0];
  const m = (id: string, hit: boolean): MatchSummary => ({ ...result, id, predictionHit: hit });

  it('uno: en singular', () => {
    const out = text(html(createElement(HitSummary, { matches: [m('1', true)] })));
    expect(out).toContain('El modelo acertó 1 de 1 pronóstico 1X2');
    expect(out).not.toContain('pronósticos');
  });

  it('varios: en plural, con separador de miles', () => {
    expect(text(html(createElement(HitSummary, { matches: [m('1', true), m('2', false)] })))).toContain('El modelo acertó 1 de 2 pronósticos 1X2');
    const many = Array.from({ length: 1200 }, (_, i) => m(String(i), i % 2 === 0));
    expect(text(html(createElement(HitSummary, { matches: many })))).toContain('El modelo acertó 600 de 1.200 pronósticos 1X2');
  });
});

describe('/combinada-6: títulos de las patas del historial con coma decimal', () => {
  it('«Más de 23,5 tiros», como la fila desplegada', () => {
    const f = readMock<Combo6File>('combo6.json');
    const base = f.history.recent[0] ?? f.days.find((d) => d.main)?.main;
    expect(base).toBeDefined();
    const combo: Combo6Combo = structuredClone(base!);
    combo.result = combo.result ?? 'miss';
    combo.legs = combo.legs.map((l, i) => ({ ...l, selection: i === 0 ? 'Más de 23.5 tiros' : 'Menos de 5.5 tarjetas', result: 'hit' as const }));
    const raw = html(createElement(HistoryBlock, { history: { ...f.history, combos: Math.max(1, f.history.combos), recent: [combo] }, now: Date.parse('2026-12-04T12:00:00Z') }));
    const titles = [...raw.matchAll(/title="([^"]*: [^"]*)"/g)].map((x) => x[1]);
    expect(titles.some((t) => t.endsWith(': Más de 23,5 tiros'))).toBe(true);
    expect(titles.some((t) => t.endsWith(': Menos de 5,5 tarjetas'))).toBe(true);
    expect(titles.join(' ')).not.toMatch(/\d\.\d/);
  });
});

describe('rachas en español con coma decimal', () => {
  it('localizeStreak: las publicadas antes del cambio se leen como las nuevas; el resto, igual', () => {
    expect(localizeStreak('Over 2.5 en 6 de 6')).toBe('Más de 2,5 goles en 6 de 6');
    expect(localizeStreak('Under 2.5 en 5 de 6')).toBe('Menos de 2,5 goles en 5 de 6');
    expect(localizeStreak('Más de 2,5 goles en 5 de 6')).toBe('Más de 2,5 goles en 5 de 6');
    expect(localizeStreak('4 victorias seguidas')).toBe('4 victorias seguidas');
  });

  it('ficha de equipo («Rachas») con un archivo antiguo', () => {
    const t = readMock<TeamFile>('teams/3001.json');
    t.form.streaks = ['3 victorias seguidas', 'Under 2.5 en 5 de 6'];
    const out = text(html(createElement(FormBlock, { data: normalizeDataFile('teams/3001.json', t) as TeamFile })));
    expect(out).toContain('Menos de 2,5 goles en 5 de 6');
    expect(out).not.toMatch(/Under|Over|2\.5/);
  });

  it('pestaña Forma del partido con un archivo antiguo', () => {
    const dir = path.join(ROOT, 'public/mock-data/matches');
    const name = fs.readdirSync(dir).find((x) => x.endsWith('.json'))!;
    const f = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as MatchFile;
    f.form!.home.streaks = ['Over 2.5 en 6 de 6'];
    f.form!.away.streaks = ['Under 2.5 en 5 de 6'];
    const file = normalizeDataFile(`matches/${name}`, f) as MatchFile;
    const out = text(html(createElement(FormTab, { file, match: file.match })));
    expect(out).toContain('Más de 2,5 goles en 6 de 6');
    expect(out).toContain('Menos de 2,5 goles en 5 de 6');
    expect(out).not.toMatch(/Over 2|Under 2/);
  });
});

describe('README: contrato de learning.json', () => {
  it('documenta updates.recordedSince y que la cadencia solo cubre desde el inicio del registro', () => {
    const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    const row = readme.split('\n').find((l) => l.startsWith('| `learning.json` |'))!;
    expect(row).toContain('`recordedSince`');
    expect(row).toContain('data-store/ledger/builds.json');
    expect(row).toMatch(/nunca posterior a ninguno de `recentBuilds` ni a `generatedAt`/);
    expect(row).toMatch(/`medianGapHours` y `maxGapHours` solo cubren desde ese instante/);
    expect(row).toContain('«sin registro»');
  });
});
