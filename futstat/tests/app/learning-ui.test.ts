/**
 * Página «Aprendizaje»: utilidades puras de src/app/lib/learning.ts (frase de estado, evidencia en español llano de cada
 * prueba campeón/aspirante, agregados semanales y ritmo de publicación).
 */
import { describe, expect, it } from 'vitest';
import type { LearningChallenger, LearningFile, LearningRound, LearningWeek } from '../../src/types/data';
import { normalizeDataFile } from '../../src/app/lib/sanitize';
import { cadence, challengerEvidence, groupByParam, learningHeadline, milli, poolWeeks, roundSummary, targetPlain, trendPhrase, windowWeeks, worsePlain } from '../../src/app/lib/learning';
import { mockLearningFile } from '../../scripts/mock-learning';

const NOW = new Date('2026-12-03T12:00:00Z');
const norm = (f: LearningFile) => normalizeDataFile('learning.json', JSON.parse(JSON.stringify(f))) as LearningFile;

const week = (from: string, n: number, accuracy: number, rps: number, market?: LearningWeek['market']): LearningWeek => ({
  week: 'x',
  from,
  to: from,
  n,
  accuracy,
  rps,
  brier: rps * 2.8,
  logLoss: 1,
  market,
});

const round: Pick<LearningRound, 'windows'> = {
  windows: {
    select: { from: '2026-10-01T14:00:00Z', to: '2026-11-26T14:00:00Z', n: 1513 },
    fresh: { from: '2026-11-26T14:00:00Z', to: '2026-12-03T14:00:00Z', n: 237 },
  },
};

const ch = (over: Partial<LearningChallenger>): LearningChallenger => ({
  paramId: 'stats.priorN',
  label: 'Estadísticas: contracción',
  from: 40,
  to: 32,
  fromText: '40',
  toText: '32',
  target: 'Córners Brier + Tarjetas Brier',
  select: { n: 1467, delta: -0.00038, ciLow: -0.00052, ciHigh: -0.00026 },
  fresh: { n: 225, delta: -0.00077 },
  worse: [],
  decision: 'adoptado',
  reason: '',
  ...over,
});

describe('agregados semanales', () => {
  it('pondera por n (y el mercado por su n emparejado)', () => {
    const p = poolWeeks([
      week('2026-11-24', 100, 0.5, 0.2, { n: 50, accuracy: 0.6, rps: 0.19, modelAccuracy: 0.5, modelRps: 0.2 }),
      week('2026-11-17', 300, 0.4, 0.22, { n: 150, accuracy: 0.4, rps: 0.21, modelAccuracy: 0.6, modelRps: 0.2 }),
    ])!;
    expect(p.n).toBe(400);
    expect(p.accuracy).toBeCloseTo(0.425, 10);
    expect(p.rps).toBeCloseTo(0.215, 10);
    expect(p.market!.n).toBe(200);
    expect(p.market!.accuracy).toBeCloseTo(0.45, 10);
    expect(p.market!.modelAccuracy).toBeCloseTo(0.575, 10);
    expect(p.from).toBe('2026-11-17');
    expect(poolWeeks([])).toBeUndefined();
  });
});

describe('frase de estado', () => {
  it('sin partidos liquidados lo dice y no afirma mejora', () => {
    const f = norm(mockLearningFile(NOW, { empty: true }));
    const h = learningHeadline(f);
    expect(h.hasLive).toBe(false);
    expect(h.sentence).toMatch(/Todavía no hay partidos liquidados/);
    expect(h.sentence).not.toMatch(/mejora frente/);
  });

  it('con registro en vivo da acierto, mercado en los mismos partidos, Brier y la tendencia', () => {
    const f = norm(mockLearningFile(NOW));
    const h = learningHeadline(f);
    expect(h.hasLive).toBe(true);
    expect(h.sentence).toMatch(/^Últimas \d semanas? \(desde el [a-zé]+ \d+ [a-z]+, \d+ partidos\)/);
    expect(h.sentence).toMatch(/acierto 1X2 \d+,\d%/);
    expect(h.sentence).toMatch(/modelo \d+,\d%, mercado \d+,\d%/);
    expect(h.sentence).toMatch(/Brier 0,\d{3}/);
    // la tendencia del mock no tiene datos suficientes: no se inventa un veredicto
    expect(f.live.trend[0].verdict).toBe('sin datos');
    expect(h.sentence).toMatch(/aún no hay partidos suficientes para compararlas/);
  });

  it('el veredicto de tendencia se traduce sin exagerar', () => {
    const base = { metric: 'rps' as const, label: 'RPS', recent: { from: '', to: '', n: 200, value: 0.205 }, previous: { from: '', to: '', n: 200, value: 0.212 }, text: '' };
    expect(trendPhrase({ ...base, verdict: 'mejora', diff: -0.007, ciLow: -0.01, ciHigh: -0.002 })).toMatch(/^mejora frente a las 4 semanas anteriores \(RPS 0,205 frente a 0,212/);
    expect(trendPhrase({ ...base, verdict: 'sin cambio claro' })).toMatch(/^igual que las 4 semanas anteriores: sin cambio claro/);
    expect(trendPhrase(undefined)).toMatch(/aún no hay partidos suficientes/);
    // el RPS solo no separa la mejora del modelo de una racha con menos sorpresas: lo dice
    expect(trendPhrase({ ...base, verdict: 'mejora', diff: -0.007, ciLow: -0.01, ciHigh: -0.002 })).toMatch(/cuántas sorpresas hubo/);
  });

  it('el titular añade la tendencia frente al mercado cuando tiene veredicto', () => {
    const f = norm(mockLearningFile(NOW));
    const w = (n: number, value: number) => ({ from: '', to: '', n, value });
    f.live.trend = [
      { metric: 'rps', label: 'RPS', recent: w(200, 0.2), previous: w(200, 0.21), diff: -0.01, ciLow: -0.02, ciHigh: -0.001, verdict: 'mejora', text: '' },
      { metric: 'rpsVsMarket', label: 'vs', recent: w(150, 0.004), previous: w(150, 0.003), diff: 0.001, ciLow: -0.003, ciHigh: 0.005, verdict: 'sin cambio claro', text: '' },
    ];
    const h = learningHeadline(f);
    expect(h.sentence).toMatch(/mejora frente a las 4 semanas anteriores/);
    expect(h.sentence).toMatch(/frente al mercado, sin cambio claro/);
  });
});

describe('evidencia de cada prueba en español llano', () => {
  it('adoptado: cuánto bajó el error, en cuántas semanas, y la confirmación', () => {
    const e = challengerEvidence(ch({}), round);
    expect(e.kind).toBe('adoptado');
    expect(e.text).toBe(
      'Bajó el error de córners y tarjetas 0,38 milésimas en 8 semanas con 1.467 partidos (intervalo del 95 % entre −0,52 y −0,26) y se confirmó en la última semana (225 partidos: −0,77). Sin efectos negativos significativos: se adopta.',
    );
  });

  it('rechazado: empeora, ruido, no se confirma o efecto lateral, en el orden de la regla', () => {
    expect(challengerEvidence(ch({ decision: 'rechazado', select: { n: 1500, delta: 0.00052, ciLow: 0.00039, ciHigh: 0.00065 } }), round)).toMatchObject({ kind: 'empeora' });
    expect(challengerEvidence(ch({ decision: 'rechazado', select: { n: 1500, delta: -0.00006, ciLow: -0.00018, ciHigh: 0.00003 } }), round).text).toMatch(/el intervalo incluye el 0: puede ser azar/);
    expect(challengerEvidence(ch({ decision: 'rechazado', fresh: { n: 200, delta: 0.0002 } }), round)).toMatchObject({ kind: 'no-confirma' });
    const side = challengerEvidence(ch({ decision: 'rechazado', worse: ['>= 1 tiro a puerta Brier (selección)', '>= 1 tiro a puerta Brier (fresca)'] }), round);
    expect(side.kind).toBe('efecto-lateral');
    expect(side.text).toMatch(/empeoró de forma significativa el error de jugador con 1\+ tiro a puerta en las semanas de selección; jugador con 1\+ tiro a puerta en la última semana\. No se cambia\.$/);
  });

  it('sin datos: dice cuántos partidos había', () => {
    const e = challengerEvidence(ch({ decision: 'sin datos', target: 'cards + teamCards', select: { n: 2 }, fresh: { n: 0 } }), round);
    expect(e.kind).toBe('sin-datos');
    expect(e.text).toBe('No había partidos suficientes con datos de tarjetas y tarjetas por equipo: 2 en la selección y 0 en la última semana. No se cambia nada hasta que los haya.');
  });

  it('objetivos y métricas legibles', () => {
    expect(targetPlain('rps + ouBrier')).toBe('1X2 y goles más/menos 2,5');
    expect(targetPlain('Córners Brier + Tarjetas Brier + Faltas Brier + Tiros Brier + Tiros a puerta Brier')).toBe('córners, tarjetas, faltas, tiros y tiros a puerta');
    expect(targetPlain('1X2 RPS')).toBe('1X2');
    expect(worsePlain(['Goleador Brier (selección)', 'Goleador log-loss (selección)', 'Más/menos 2.5 Brier (fresca)'])).toBe('goleador en las semanas de selección; más/menos 2,5 en la última semana');
    expect(targetPlain('Tarjetas Brier + Tarjetas equipo Brier · segmento Árbitro >= 5 previos')).toBe('tarjetas y tarjetas por equipo (solo partidos con un árbitro de 5 o más partidos previos)');
    expect(milli(-0.00041)).toBe('−0,41');
    expect(milli(0.00005)).toBe('+0,05');
    expect(milli(0.000004)).toBe('+0,004');
    expect(windowWeeks(round.windows.select.from, round.windows.select.to)).toBe(8);
  });

  it('resumen de ronda y agrupación por parámetro', () => {
    const f = norm(mockLearningFile(NOW));
    const withAdoption = f.tuning.rounds.find((r) => r.adopted.length)!;
    expect(roundSummary(withAdoption)).toMatch(/^\d+ pruebas · 1 cambio adoptado$/);
    const without = f.tuning.rounds.find((r) => !r.adopted.length)!;
    expect(roundSummary(without)).toMatch(/ninguna mejora significativa: no se cambia nada$/);
    const g = groupByParam(withAdoption.tested);
    expect(g.length).toBe(new Set(withAdoption.tested.map((t) => t.paramId)).size);
    expect(g.flatMap((x) => x.items)).toHaveLength(withAdoption.tested.length);
  });
});

describe('ritmo de publicación', () => {
  it('ordena, quita duplicados y mide huecos', () => {
    const now = Date.parse('2026-12-03T12:00:00Z');
    const c = cadence(['2026-12-03T11:00:00Z', '2026-12-03T07:00:00Z', '2026-12-03T11:00:00Z', 'nunca', '2026-12-01T10:00:00Z'], now);
    expect(c.builds).toHaveLength(3);
    expect(c.gaps.map((g) => g.hours)).toEqual([45, 4]);
    expect(c.last24h).toBe(2);
  });
});
