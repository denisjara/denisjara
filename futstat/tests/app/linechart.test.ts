/**
 * LineChart (src/app/components/LineChart.tsx): el eje Y nunca repite etiquetas contiguas («0,281 · 0,281 · 0,281» con
 * 3 decimales y paso 0,0002) ni pone marcas en valores que su formato no puede escribir, y `minSpan` evita que una
 * diferencia minúscula (0,0008 de RPS) llene todo el alto. Los ejes que ya estaban bien no cambian.
 */
import path from 'node:path';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { num, pct } from '../../src/app/lib/format';
import { niceTicks } from '../../src/app/lib/ticks';

type LinePoint = { x: number | string; y: number; faint?: boolean };
type Props = {
  series: { id: string; label: string; points: LinePoint[]; color?: string }[];
  height?: number;
  yFormat?: (v: number) => string;
  yDomain?: [number, number];
  minSpan?: number;
  yLimits?: [number, number];
  refLines?: { y: number; label: string }[];
  ariaLabel: string;
};
type Mod = {
  LineChart: (p: Props) => ReactElement;
  yAxisTicks: (lo: number, hi: number, fmt: (v: number) => string, opts?: { count?: number; fixedDomain?: boolean }) => { ticks: number[]; lo: number; hi: number };
  withMinSpan: (lo: number, hi: number, minSpan: number | undefined, limits?: [number, number]) => [number, number];
};
// el .tsx se carga en tiempo de ejecución (tsconfig.node.json no compila JSX; el componente lo comprueba tsconfig.app.json)
const M = (await import(path.resolve(__dirname, '../../src/app/components/LineChart.tsx'))) as Mod;

const f3 = (v: number) => num(v, 3);
const f0 = (v: number) => num(v, 0);
const p0 = (v: number) => pct(v, 0);

/** etiquetas del eje Y (de abajo arriba no importa: se comparan contiguas) y su posición vertical */
function yLabels(h: string): { y: number; label: string }[] {
  return [...h.matchAll(/<text x="[\d.]+" y="([\d.-]+)" dy="0.32em" text-anchor="end"[^>]*>([^<]+)<\/text>/g)].map((m) => ({ y: Number(m[1]), label: m[2] }));
}
const circles = (h: string) => [...h.matchAll(/<circle cx="[\d.]+" cy="([\d.]+)" r="4"/g)].map((m) => Number(m[1]));

const noAdjacentRepeats = (labels: string[]) => labels.every((l, i) => i === 0 || l !== labels[i - 1]);

describe('eje Y: marcas que el formato distingue', () => {
  it('el caso del hallazgo (RPS 0,2802 frente a 0,2811 con 3 decimales): marcas distintas y exactas', () => {
    // dominio automático: datos ± 12 % del tramo
    const span = 0.28105 - 0.28022;
    const lo = 0.28022 - span * 0.12;
    const hi = 0.28105 + span * 0.12;
    expect(niceTicks(lo, hi, 4).map(f3)).toEqual(['0,280', '0,280', '0,281', '0,281', '0,281']); // el fallo de antes
    const a = M.yAxisTicks(lo, hi, f3);
    expect(a.ticks.map(f3)).toEqual(['0,280', '0,281']);
    expect(a.ticks).toEqual([0.28, 0.281]);
    expect(a.lo).toBeLessThanOrEqual(0.28);
    expect(a.hi).toBe(hi);
  });

  it('los ejes que ya estaban bien no cambian (Elo, xG con el 0, porcentajes, probabilidades)', () => {
    for (const [lo, hi, fmt] of [
      [1425, 1575, f0],
      [-0.3, 2.8, (v: number) => num(v, 1)],
      [0, 1, p0],
      [0.38, 0.62, p0],
      [0.18, 0.24, f3],
      [-0.05, 0.05, f3],
    ] as const) {
      expect(M.yAxisTicks(lo, hi, fmt)).toEqual({ ticks: niceTicks(lo, hi, 4), lo, hi });
    }
  });

  it('otros ejes con el mismo fallo: Elo casi plano y porcentajes con un tramo de menos de un punto', () => {
    const elo = M.yAxisTicks(1499.88, 1501.12, f0);
    expect(noAdjacentRepeats(elo.ticks.map(f0))).toBe(true);
    expect(elo.ticks).toEqual([1500, 1501]);
    const acc = M.yAxisTicks(0.5212, 0.5248, p0);
    expect(noAdjacentRepeats(acc.ticks.map(p0))).toBe(true);
    expect(acc.ticks.length).toBeGreaterThanOrEqual(2);
    for (const t of acc.ticks) expect(Math.abs(t * 100 - Math.round(t * 100))).toBeLessThan(1e-9);
  });

  it('dominio fijo: no se amplía; formato raro: como último recurso se quitan las repetidas', () => {
    const fixed = M.yAxisTicks(0.28012, 0.28115, f3, { fixedDomain: true });
    expect(fixed.lo).toBe(0.28012);
    expect(fixed.hi).toBe(0.28115);
    expect(noAdjacentRepeats(fixed.ticks.map(f3))).toBe(true);
    const odd = (v: number) => (v > 0.5 ? 'alto' : 'bajo');
    const o = M.yAxisTicks(0, 1, odd, { fixedDomain: true });
    expect(noAdjacentRepeats(o.ticks.map(odd))).toBe(true);
  });

  it('withMinSpan: abre el dominio alrededor del centro sin cruzar los límites', () => {
    const [x, y] = M.withMinSpan(0.28, 0.282, 0.02);
    expect(x).toBeCloseTo(0.271, 12);
    expect(y).toBeCloseTo(0.291, 12);
    expect(M.withMinSpan(0.2, 0.3, 0.02)).toEqual([0.2, 0.3]); // ya es más alto
    expect(M.withMinSpan(0.2, 0.3, undefined)).toEqual([0.2, 0.3]);
    const [a, b] = M.withMinSpan(0.002, 0.004, 0.02, [0, 1]);
    expect(a).toBe(0);
    expect(b).toBeCloseTo(0.02, 12);
    const [c, d] = M.withMinSpan(0.99, 0.995, 0.1, [0, 1]);
    expect(d).toBe(1);
    expect(c).toBeCloseTo(0.9, 12);
    expect(M.withMinSpan(0.4, 0.41, 5, [0, 1])).toEqual([0, 1]);
  });
});

describe('LineChart', () => {
  const week = (from: string, y: number) => ({ x: new Date(`${from}T00:00:00Z`).toISOString(), y });
  const rps = [
    { id: 'model', label: 'Modelo', points: [week('2026-11-30', 0.28022)] },
    { id: 'market', label: 'Mercado', points: [week('2026-11-30', 0.28105)] },
  ];

  it('sin minSpan: el eje del hallazgo ya no repite etiquetas', () => {
    const h = renderToStaticMarkup(createElement(M.LineChart, { series: rps, height: 200, yFormat: f3, ariaLabel: 'RPS' }));
    const labels = yLabels(h).map((l) => l.label);
    expect(labels.length).toBeGreaterThanOrEqual(2);
    expect(noAdjacentRepeats(labels)).toBe(true);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('con minSpan (RPS 0,020): 0,0008 de diferencia ocupa una franja pequeña del alto, con marcas de 0,005', () => {
    const h = renderToStaticMarkup(createElement(M.LineChart, { series: rps, height: 200, yFormat: f3, minSpan: 0.02, yLimits: [0, 1], ariaLabel: 'RPS' }));
    const labels = yLabels(h).map((l) => l.label);
    expect(labels).toEqual(['0,275', '0,280', '0,285', '0,290']);
    const [a, b] = circles(h);
    expect(Math.abs(a - b)).toBeLessThan(200 * 0.1); // antes: casi todo el alto (≈ 0,8 × 200 px)
    const without = circles(renderToStaticMarkup(createElement(M.LineChart, { series: rps, height: 200, yFormat: f3, ariaLabel: 'RPS' })));
    expect(Math.abs(without[0] - without[1])).toBeGreaterThan(200 * 0.3);
  });

  it('con minSpan y acierto en porcentaje: etiquetas enteras distintas, sin pasar de 0 % ni de 100 %', () => {
    const acc = [
      { id: 'model', label: 'Modelo', points: [week('2026-11-23', 0.5), week('2026-11-30', 0.51)] },
      { id: 'market', label: 'Mercado', points: [week('2026-11-23', 0.505), week('2026-11-30', 0.5)] },
    ];
    const labels = yLabels(renderToStaticMarkup(createElement(M.LineChart, { series: acc, height: 200, yFormat: p0, minSpan: 0.1, yLimits: [0, 1], ariaLabel: 'Acierto' }))).map((l) => l.label);
    expect(labels.length).toBeGreaterThanOrEqual(3);
    expect(new Set(labels).size).toBe(labels.length);
    for (const l of labels) expect(l).toMatch(/^\d{1,3}%$/);
  });
});
