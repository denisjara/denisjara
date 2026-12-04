/**
 * LineChart: el eje Y automático no cruza `yLimits` tampoco por el relleno (hallazgo: con todos los puntos de «Acierto»
 * al 100 % el eje iba de 96 % a 104 %; al 0 %, de −100 % a 100 %). Antes `yLimits` solo frenaba la apertura por
 * `minSpan`, y una serie plana se rellenaba un 5 % de |y| (±1 en 0) sin pasar por ella.
 */
import path from 'node:path';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { num, pct } from '../../src/app/lib/format';

type Props = {
  series: { id: string; label: string; points: { x: number | string; y: number; faint?: boolean }[] }[];
  height?: number;
  yFormat?: (v: number) => string;
  minSpan?: number;
  yLimits?: [number, number];
  ariaLabel: string;
};
type Mod = {
  LineChart: (p: Props) => ReactElement;
  withMinSpan: (lo: number, hi: number, minSpan: number | undefined, limits?: [number, number]) => [number, number];
};
// el .tsx se carga en tiempo de ejecución (tsconfig.node.json no compila JSX)
const M = (await import(path.resolve(__dirname, '../../src/app/components/LineChart.tsx'))) as Mod;

const p0 = (v: number) => pct(v, 0);
const f3 = (v: number) => num(v, 3);
const week = (from: string, y: number, faint = false) => ({ x: new Date(`${from}T00:00:00Z`).toISOString(), y, faint });
const yLabels = (h: string) => [...h.matchAll(/<text x="[\d.]+" y="[\d.-]+" dy="0.32em" text-anchor="end"[^>]*>([^<]+)<\/text>/g)].map((m) => m[1]);
const asPct = (l: string) => Number(l.replace('%', '').replace('−', '-').replace(',', '.'));

/** Gráfico «Acierto» de /aprendizaje (parts.tsx: pct(v, 0), minSpan 0,1, yLimits [0, 1]). */
function accuracyAxis(model: { from: string; y: number; faint?: boolean }[], market = model): string[] {
  const series = [
    { id: 'model', label: 'Modelo', points: model.map((p) => week(p.from, p.y, p.faint)) },
    { id: 'market', label: 'Mercado', points: market.map((p) => week(p.from, p.y, p.faint)) },
  ];
  return yLabels(renderToStaticMarkup(createElement(M.LineChart, { series, height: 180, yFormat: p0, minSpan: 0.1, yLimits: [0, 1], ariaLabel: 'Acierto' })));
}

describe('eje del acierto dentro de 0 %–100 %', () => {
  it('todos los puntos al 100 %: el eje va del 90 % al 100 % (antes 96 %…104 %)', () => {
    const labels = accuracyAxis([{ from: '2026-11-30', y: 1 }]);
    expect(labels[0]).toBe('90%');
    expect(labels[labels.length - 1]).toBe('100%');
    for (const l of labels) expect(asPct(l)).toBeLessThanOrEqual(100);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('todos al 0 %: del 0 % al 10 % (antes −100 %…100 %)', () => {
    const labels = accuracyAxis([{ from: '2026-11-30', y: 0 }, { from: '2026-12-07', y: 0 }]);
    expect(labels[0]).toBe('0%');
    expect(labels[labels.length - 1]).toBe('10%');
    for (const l of labels) expect(asPct(l)).toBeGreaterThanOrEqual(0);
  });

  it('una sola semana tenue al 100 % y series no planas pegadas al límite: nunca por encima del 100 %', () => {
    for (const labels of [
      accuracyAxis([{ from: '2026-11-30', y: 1, faint: true }]),
      accuracyAxis([{ from: '2026-11-23', y: 0.5 }, { from: '2026-11-30', y: 1 }]),
      accuracyAxis([{ from: '2026-11-23', y: 0.98 }, { from: '2026-11-30', y: 1 }]),
    ]) {
      expect(labels.length).toBeGreaterThanOrEqual(2);
      for (const l of labels) expect(asPct(l)).toBeGreaterThanOrEqual(0);
      for (const l of labels) expect(asPct(l)).toBeLessThanOrEqual(100);
    }
  });

  it('withMinSpan recorta también el relleno a los límites', () => {
    expect(M.withMinSpan(0.95, 1.05, 0.1, [0, 1])[1]).toBe(1);
    expect(M.withMinSpan(0.95, 1.05, 0.1, [0, 1])[0]).toBeCloseTo(0.9, 12);
    expect(M.withMinSpan(-1, 1, 0.1, [0, 1])).toEqual([0, 1]);
    expect(M.withMinSpan(0.44, 1.06, 0.1, [0, 1])).toEqual([0.44, 1]);
    // sin límites (Elo, xG…), sin cambios
    expect(M.withMinSpan(1425, 1575, undefined)).toEqual([1425, 1575]);
    expect(M.withMinSpan(-0.3, 2.8, 0.1)).toEqual([-0.3, 2.8]);
  });
});

describe('los demás ejes no cambian', () => {
  it('serie plana sin minSpan (Elo constante): relleno del 5 % como antes', () => {
    const series = [{ id: 'elo', label: 'Elo', points: [week('2026-11-23', 1500), week('2026-11-30', 1500)] }];
    const labels = yLabels(renderToStaticMarkup(createElement(M.LineChart, { series, height: 180, yFormat: (v) => num(v, 0), ariaLabel: 'Elo' })));
    expect(Number(labels[0].replace('.', ''))).toBeLessThan(1500);
    expect(Number(labels[labels.length - 1].replace('.', ''))).toBeGreaterThan(1500);
  });

  it('RPS plano con minSpan 0,020: un tramo de 0,020 alrededor del valor', () => {
    const series = [{ id: 'model', label: 'Modelo', points: [week('2026-11-30', 0.28)] }];
    const labels = yLabels(renderToStaticMarkup(createElement(M.LineChart, { series, height: 180, yFormat: f3, minSpan: 0.02, yLimits: [0, 1], ariaLabel: 'RPS' })));
    expect(labels[0]).toBe('0,270');
    expect(labels[labels.length - 1]).toBe('0,290');
  });
});
