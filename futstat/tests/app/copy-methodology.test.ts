/**
 * /modelo › Metodología: las secciones de model.json (pipeline/publish/methodology.ts) se muestran tal cual en la
 * página (src/app/pages/extra/ModelSections.tsx no localiza números: el texto lleva miles en español, «17.294», que un
 * cambio ciego de punto por coma rompería). Por eso cada cifra se escribe con coma decimal EN ORIGEN: parámetros
 * («ξ = 0,0019», «0,25 de Kelly») y etiquetas de mercado que llegan con punto («Más de 6,5 tiros a puerta»).
 */
import { describe, expect, it } from 'vitest';
import type { Combo6File, DailyFile, LongshotFile } from '../../src/types/data';
import { MODEL } from '../../pipeline/config';
import type { BuildContext } from '../../pipeline/publish/context';
import { type DailyFamiliesSummary, combo6Section, dailySection, esDecimals, esNum, longshotSection, methodologySections } from '../../pipeline/publish/methodology';

/** Cifras con punto decimal que quedan en un texto (quitados antes los miles en español: «1.148», «12.715»). */
const dotDecimals = (s: string) => s.replace(/(?<![\d.])[1-9]\d{0,2}(?:\.\d{3})+(?![\d.])/g, '#').match(/\d\.\d+/g) ?? [];

const families: DailyFamiliesSummary = {
  published: [
    { label: 'Más de 6.5 tiros a puerta', source: 'con cuotas', n: 265, hits: 242 },
    { label: 'Un equipo: más de 2.5 tiros a puerta', source: 'con cuotas', n: 1148, hits: 1025 },
    { label: 'Menos de 29.5 faltas', source: 'con cuotas', n: 1194, hits: 1051 },
  ],
  unvalidated: [{ label: 'Menos de 11.5 tiros a puerta', source: 'sin cuotas', n: 17, hits: 13 }],
  discarded: ['Más de 8.5 tiros a puerta', 'Jugador: 1+ tiro'],
};

/** Contexto mínimo del build: lo que methodologySections lee de ctx (suite y nombres de competición). */
const ctx = {
  suite: {
    dcModels: new Map([
      ['esp.1', { rho: -0.06, homeAdv: 1.25 }],
      ['eng.1', { rho: -0.04, homeAdv: 1.21 }],
    ]),
    eloBuild: { samples: new Array(17294).fill(0), drawParams: { drawBase: 0.283, drawScale: 312 } },
    eloGoal: { a: 0.312, c: 0.081, n: 12715 },
  },
  compNames: new Map<string, string>(),
  refDate: '2026-12-03',
} as unknown as BuildContext;

const longshots = {
  track: {
    from: '2026-06-01',
    to: '2026-12-02',
    byKind: [
      { kind: 'combinada', label: 'Combinada más de 1.5 goles', bets: 40, hits: 6, voids: 0, hitRate: 0.15, expectedHitRate: 0.17, avgOdds: 7.25, longestLosingStreak: 12, excluded: 'acierto 15,0 % frente a 17,0 % previsto' },
    ],
    calibration: [],
  },
} as unknown as LongshotFile;

const combo6 = {
  history: {
    from: '2026-06-01',
    to: '2026-12-02',
    days: 150,
    combos: 80,
    settled: 80,
    hits: 6,
    hitRate: 0.075,
    expectedHitRate: 0.11,
    avgLegs: 7.05,
    avgBookOdds: 6.01,
    avgFairOdds: 9.02,
    longestLosingStreak: 29,
    byCategory: [{ category: 'tiros_puerta', label: 'Equipo: más de 2.5 tiros a puerta', legs: 104, hits: 73, hitRate: 0.702, expectedHitRate: 0.716 }],
    recent: [],
  },
} as unknown as Combo6File;

const sections = methodologySections({
  ctx,
  competitions: 74,
  teams: 1450,
  players: 21000,
  valueBets: 12,
  daily: {} as DailyFile,
  dailyFamilies: families,
  longshots,
  combo6,
});
const byTitle = (t: string) => sections.find((s) => s.title === t)!.body.join('\n');

describe('metodología de /modelo: coma decimal en origen', () => {
  it('ξ y la fracción de Kelly con coma (antes «ξ = 0.0019» y «0.25 de Kelly»)', () => {
    const dc = byTitle('Dixon-Coles con decaimiento temporal');
    expect(dc).toMatch(/con ξ = 0,\d+ \(vida media ≈ \d+ días\)/);
    expect(dc).not.toMatch(/ξ = 0\.\d/);
    const kelly = byTitle('Apuestas de valor y criterio de Kelly fraccional');
    expect(MODEL.kellyFraction).toBe(0.25);
    expect(kelly).toContain('en versión fraccional (0,25 de Kelly)');
    expect(kelly).not.toContain('0.25');
  });

  it('las listas de reglas de «Pronósticos del día» localizan las líneas de mercado', () => {
    const daily = byTitle('Pronósticos del día');
    expect(daily).toContain('Más de 6,5 tiros a puerta · con cuotas (242/265)');
    expect(daily).toContain('Un equipo: más de 2,5 tiros a puerta · con cuotas (1025/1148)');
    expect(daily).toContain('Menos de 29,5 faltas · con cuotas');
    expect(daily).toContain('No publicadas (sin validación suficiente fuera de muestra o sin franja oro): Menos de 11,5 tiros a puerta · sin cuotas (13/17).');
    expect(daily).toContain('Sin regla (su probabilidad no llega a un 82 % recalibrado con muestra suficiente): Más de 8,5 tiros a puerta; Jugador: 1+ tiro.');
    expect(dotDecimals(daily)).toEqual([]);
  });

  it('etiquetas de «Cuota alta 6+» y «Combinada cuota 6» también con coma', () => {
    expect(byTitle('Cuota alta 6+')).toContain('combinada más de 1,5 goles: 6 de 40');
    expect(byTitle('Combinada cuota 6 (mercados mezclados)')).toContain('equipo: más de 2,5 tiros a puerta 70,2 % / 71,6 % (104)');
  });

  it('ninguna sección publica cifras con punto decimal; los miles en español siguen con punto', () => {
    for (const s of sections) {
      for (const line of s.body) expect(dotDecimals(line), `${s.title}: ${line.slice(0, 120)}`).toEqual([]);
    }
    const all = sections.map((s) => s.body.join('\n')).join('\n');
    expect(all).toContain('17.294 partidos terminados'); // n0: miles con punto, sin tocar
  });

  it('dailySection sola (sin historial) también localiza las listas', () => {
    const s = dailySection(undefined, families).body.join('\n');
    expect(s).toContain('Más de 6,5 tiros a puerta');
    expect(dotDecimals(s)).toEqual([]);
  });

  it('combo6Section y longshotSection solos no dejan puntos decimales', () => {
    expect(dotDecimals(combo6Section(combo6).body.join('\n'))).toEqual([]);
    expect(dotDecimals(longshotSection(longshots).body.join('\n'))).toEqual([]);
  });
});

describe('esNum y esDecimals', () => {
  it('esNum: parámetro con coma, sin redondear ni agrupar', () => {
    expect(esNum(0.0019)).toBe('0,0019');
    expect(esNum(0.25)).toBe('0,25');
    expect(esNum(20)).toBe('20');
    expect(esNum(1500)).toBe('1500');
  });

  it('esDecimals: líneas de mercado y hándicaps', () => {
    expect(esDecimals('Más de 6.5 tiros a puerta')).toBe('Más de 6,5 tiros a puerta');
    expect(esDecimals('Menos de 29.5 faltas.')).toBe('Menos de 29,5 faltas.');
    expect(esDecimals('Osasuna -0.5 · Austin FC +1.25 · Hándicap −0.75')).toBe('Osasuna -0,5 · Austin FC +1,25 · Hándicap −0,75');
    expect(esDecimals('ξ = 0.0019 (0.25 de Kelly)')).toBe('ξ = 0,0019 (0,25 de Kelly)');
    expect(esDecimals('entre 2.5-3.5 goles')).toBe('entre 2,5-3,5 goles');
    expect(esDecimals('0.125')).toBe('0,125');
  });

  it('esDecimals no corrompe versiones, identificadores, URLs, fechas, rangos ni miles', () => {
    for (const s of [
      'versión 1.2.3',
      'v1.2',
      'ou-2.5',
      'ah-home--0.5',
      'https://site.api.espn.com/apis/v2.1/sports',
      '2026-12-03',
      '3-dic-2026',
      '1-0',
      '70–80 %',
      '17.294 partidos',
      '12.715 de los 17.294',
      '1.000.000',
      'Jugador: 1+ tiro',
      'Más de 6,5 tiros',
      'r-2026-12-03',
    ]) {
      expect(esDecimals(s), s).toBe(s);
    }
  });
});
