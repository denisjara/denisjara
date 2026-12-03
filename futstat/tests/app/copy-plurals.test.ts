/**
 * Concordancia con la cifra en «Combinada cuota 6» (src/app/pages/Combo6Page.tsx y combo6/parts.tsx): con un solo
 * partido la web decía «1 partido analizados», «1 partido con patas de 1 analizados» y «Últimas 1 combinadas».
 * El participio o adjetivo que acompaña a la cifra va en singular con 1 y en plural con el resto (también 0).
 */
const PREV_TZ = process.env.TZ;
process.env.TZ = 'Europe/Madrid';

import fs from 'node:fs';
import path from 'node:path';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterAll, describe, expect, it } from 'vitest';
import type { Combo6Combo, Combo6Day, Combo6File, Combo6History } from '../../src/types/data';
import { normalizeDataFile } from '../../src/app/lib/sanitize';

afterAll(() => {
  if (PREV_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = PREV_TZ;
});

const ROOT = path.resolve(__dirname, '../..');

/** .tsx en tiempo de ejecución: tsconfig.node.json (que compila tests/) no tiene JSX ni DOM. */
type Parts = {
  combo6CountsEyebrow: (c: Pick<Combo6Day['counts'], 'matches' | 'eligibleMatches'>) => string;
  combo6CountsLine: (c: Combo6Day['counts']) => string;
  recentCombosTitle: (n: number) => string;
  estimatedOddsText: (estimated: number, legs: number) => string;
  HistoryBlock: (p: { history: Combo6History; now: number }) => ReactElement;
  Combo6Warning: (p: { history?: Combo6History }) => ReactElement;
  ComboTicket: (p: { combo: Combo6Combo; now: number; day: string; dayLabel?: string; main?: boolean }) => ReactElement;
};
const P = (await import(path.join(ROOT, 'src/app/pages/combo6/parts.tsx'))) as Parts;

const html = (el: ReactElement) => renderToStaticMarkup(createElement(MemoryRouter, null, el));
const text = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

const team = (id: string) => ({ id, name: `Equipo ${id}`, short: `E${id}`, abbr: `E${id}` });
const leg = (id: string, category: string, extra: Record<string, unknown> = {}) => ({
  matchId: id,
  compId: 'esp.1',
  compName: 'LaLiga',
  kickoff: `2026-11-27T${String(10 + Number(id)).padStart(2, '0')}:00:00Z`,
  home: team(`${id}1`),
  away: team(`${id}2`),
  category,
  marketId: 'ou-2.5',
  market: 'Más/Menos 2.5 goles',
  selection: 'Más de 2.5 goles',
  prob: 0.75,
  fairOdds: 1 / 0.75,
  bookOdds: 1.25,
  bookOddsEstimated: true,
  oddsSource: 'estimada',
  ...extra,
});
const combo = (legs: unknown[], extra: Record<string, unknown> = {}) => ({ id: `c6-${legs.length}`, date: '2026-11-27', scope: 'todas', label: 'Combinada 6 del día', legs, ...extra });
const file = (history: Record<string, unknown>, main?: unknown) =>
  normalizeDataFile('combo6.json', {
    generatedAt: '2026-11-27T08:00:00Z',
    rule: { targetMin: 6, targetMax: 8, legMinProb: 0.7, legMaxProb: 0.88, minLegs: 4, maxLegs: 9, minCategories: 4, maxPerCategory: 2 },
    days: [{ date: '2026-11-27', main, byCompetition: [], counts: { matches: 4, eligibleMatches: 4, candidateLegs: 9 } }],
    history,
    note: 'Nota +18.',
  }) as Combo6File;
const NOW = Date.parse('2026-11-27T08:00:00Z');

describe('combinada cuota 6: cuentas del día', () => {
  it('antetítulo: «analizado» concuerda con los partidos analizados', () => {
    expect(P.combo6CountsEyebrow({ eligibleMatches: 1, matches: 1 })).toBe('1 partido con patas de 1 analizado');
    expect(P.combo6CountsEyebrow({ eligibleMatches: 0, matches: 1 })).toBe('0 partidos con patas de 1 analizado');
    expect(P.combo6CountsEyebrow({ eligibleMatches: 1, matches: 3 })).toBe('1 partido con patas de 3 analizados');
    expect(P.combo6CountsEyebrow({ eligibleMatches: 15, matches: 15 })).toBe('15 partidos con patas de 15 analizados');
    expect(P.combo6CountsEyebrow({ eligibleMatches: 0, matches: 0 })).toBe('0 partidos con patas de 0 analizados');
    expect(P.combo6CountsEyebrow({ eligibleMatches: 1200, matches: 1500 })).toBe('1.200 partidos con patas de 1.500 analizados');
  });

  it('línea bajo «no hay combinada»: «1 partido analizado · 1 partido con alguna pata · 6 patas candidatas»', () => {
    expect(P.combo6CountsLine({ matches: 1, eligibleMatches: 1, candidateLegs: 6 })).toBe('1 partido analizado · 1 partido con alguna pata · 6 patas candidatas');
    expect(P.combo6CountsLine({ matches: 2, eligibleMatches: 0, candidateLegs: 1 })).toBe('2 partidos analizados · 0 partidos con alguna pata · 1 pata candidata');
  });

  it('la página usa los textos con concordancia (sin «analizados» fijo junto a plural())', () => {
    const page = fs.readFileSync(path.join(ROOT, 'src/app/pages/Combo6Page.tsx'), 'utf8');
    expect(page).toContain('eyebrow={combo6CountsEyebrow(day.counts)}');
    expect(page).toContain('{combo6CountsLine(day.counts)}');
    expect(page).not.toMatch(/\)\}?\s*analizados/);
  });
});

describe('combinada cuota 6: historial y boleto', () => {
  it('«Última combinada» con una y «Últimas N combinadas» con varias', () => {
    expect(P.recentCombosTitle(1)).toBe('Última combinada');
    expect(P.recentCombosTitle(2)).toBe('Últimas 2 combinadas');
    expect(P.recentCombosTitle(14)).toBe('Últimas 14 combinadas');
  });

  it('HistoryBlock con una sola combinada reciente dice «Última combinada», no «Últimas 1 combinadas»', () => {
    const legs = ['1', '2', '3', '4'].map((id, i) => leg(id, ['goles', 'corners', 'ganador', 'tiros'][i], { result: 'hit' }));
    const one = file({ from: '2026-06-01', to: '2026-11-26', days: 3, combos: 1, settled: 1, hits: 1, recent: [combo(legs, { date: '2026-11-20' })], byCategory: [] }).history;
    expect(one.recent).toHaveLength(1);
    const t = text(html(createElement(P.HistoryBlock, { history: one, now: NOW })));
    expect(t).toContain('Última combinada');
    expect(t).not.toMatch(/Últimas 1 combinadas/);
    expect(t).toContain('armado 1 combinada en 3 días con partidos');

    const two = file({ from: '2026-06-01', to: '2026-11-26', days: 3, combos: 2, settled: 2, hits: 1, recent: [combo(legs, { date: '2026-11-20' }), combo(legs, { date: '2026-11-19', id: 'b' })], byCategory: [] }).history;
    expect(text(html(createElement(P.HistoryBlock, { history: two, now: NOW })))).toContain('Últimas 2 combinadas');
  });

  it('aviso fijo: «1 de cada N combinadas» con la palabra en su número', () => {
    const h = (settled: number, hits: number) => ({ ...file({}).history, settled, hits }) as Combo6History;
    expect(text(html(createElement(P.Combo6Warning, { history: h(9, 1) })))).toContain('acertó 1 de cada 9 combinadas.');
    expect(text(html(createElement(P.Combo6Warning, { history: h(3, 3) })))).toContain('acertó 1 de cada 1 combinada.');
  });

  it('boleto: «mercado distinto/mercados distintos» y cuotas estimadas en singular o plural', () => {
    expect(P.estimatedOddsText(1, 6)).toBe('1 de 6 cuotas es estimada: compruébala en tu casa.');
    expect(P.estimatedOddsText(3, 6)).toBe('3 de 6 cuotas son estimadas: compruébalas en tu casa.');
    expect(P.estimatedOddsText(6, 6)).toBe('Todas las cuotas son estimadas (la justa menos el margen típico): compruébalas en tu casa.');
    expect(P.estimatedOddsText(1, 1)).toBe('La cuota es estimada (la justa menos el margen típico): compruébala en tu casa.');

    const four = file({}, combo(['1', '2', '3', '4'].map((id, i) => leg(id, ['goles', 'corners', 'ganador', 'tiros'][i], i ? { oddsSource: 'casa', bookOddsEstimated: false } : {})))).days[0].main!;
    const t4 = text(html(createElement(P.ComboTicket, { combo: four, now: NOW, day: '2026-11-27', main: true })));
    expect(t4).toContain('4 mercados distintos');
    expect(t4).toContain('1 de 4 cuotas es estimada: compruébala en tu casa.');

    // la app no valida el mínimo de mercados de la regla: el boleto tiene que leerse bien también con uno
    const single = { ...four, legs: four.legs.map((l) => ({ ...l, category: 'goles' as const })), categories: 1 } as Combo6Combo;
    expect(text(html(createElement(P.ComboTicket, { combo: single, now: NOW, day: '2026-11-27' })))).toContain('1 mercado distinto');
  });
});

describe('otras cifras con participio en las páginas de este cambio', () => {
  const src = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');
  it('ningún participio/adjetivo plural fijo tras plural() o int()', () => {
    const fixed = /(?:plural\([^)]*\)|int\([^)]*\))\}?\s*(?:<\/strong>\s*)?(?:analizad|predich|evaluad|publicad|empezad|distint)os\b/;
    for (const f of ['src/app/pages/Combo6Page.tsx', 'src/app/pages/combo6/parts.tsx', 'src/app/pages/ModelPage.tsx', 'src/app/pages/ValuePage.tsx', 'src/app/pages/PlayersPage.tsx']) {
      expect(src(f), f).not.toMatch(fixed);
    }
    expect(src('src/app/pages/ModelPage.tsx')).toContain("plural(bt.matches, 'partido predicho', 'partidos predichos')");
    expect(src('src/app/pages/ValuePage.tsx')).toContain("bets.length === 1 ? 'pick publicado' : 'picks publicados'");
    expect(src('src/app/pages/ValuePage.tsx')).toContain("startedCount === 1 ? 'ya empezado' : 'ya empezados'");
  });
});
