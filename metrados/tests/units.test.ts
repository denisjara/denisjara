import { describe, expect, it } from 'vitest';
import { sheetLegend } from '../src/app/plan-image';
import { buildRow, buildSheet } from '../src/core/metrado';
import { emptyProject, type Measurement, type Partida, type Project, type Sheet } from '../src/core/model';
import { detectScales, formatNumber, mPerUnitFromRatio, parseNumber, roundTo } from '../src/core/units';
import { ALL_SNAPS, snapCandidates, snapPoint, VectorBuilder } from '../src/core/vector';

describe('escalas escritas en el plano', () => {
  it('notas métricas: ESC. 1/50, ESCALA 1:75, E=1/100; las fracciones de pulgada no cuentan', () => {
    expect(detectScales(['ESC. 1/50', 'PLANTA ESCALA 1:75', 'ESC. 1/50', 'ø 1/2"', 'ø 3/4"', 'E=1/100'])).toEqual([50, 75, 100]);
    expect(detectScales(['tubería 1/2"', 'fierro 3/8"', 'N.T.T. +0.15'])).toEqual([]);
  });

  it('notas en pulgadas = pies: 1/4" = 1\'-0" es 1:48', () => {
    expect(detectScales(['1/4" = 1\'-0"'])).toEqual([48]);
    expect(detectScales(['SCALE: 1/8" = 1\'-0"', '1/8" = 1\'-0"'])).toEqual([96]);
    expect(detectScales(['3/16" = 1\'-0"'])).toEqual([64]);
    expect(detectScales(['1 1/2" = 1\'-0"'])).toEqual([8]);
    expect(detectScales(['1" = 20\''])).toEqual([240]);
    // una cota en pies y pulgadas no es una escala
    expect(detectScales(['10\'-8 1/2"', '5\'-0"', '8\'-5" CLG'])).toEqual([]);
  });
});

describe('números', () => {
  it('redondeo estable y formato peruano', () => {
    expect(roundTo(1.005, 2)).toBe(1.01);
    expect(roundTo(2.675, 2)).toBe(2.68);
    expect(roundTo(-1.005, 2)).toBe(-1.01);
    expect(formatNumber(1234.5, 2)).toBe('1,234.50');
    expect(formatNumber(-0.001, 2)).toBe('0.00');
  });

  it('acepta coma o punto decimal y separadores de miles', () => {
    expect(parseNumber('3,25')).toBe(3.25);
    expect(parseNumber('3.25')).toBe(3.25);
    expect(parseNumber('1,234.5')).toBe(1234.5);
    expect(parseNumber('1.234,5')).toBe(1234.5);
    expect(parseNumber('1.')).toBe(1);
    expect(parseNumber('abc')).toBeNull();
    expect(parseNumber('')).toBeNull();
  });
});

describe('candidatos de enganche', () => {
  // Esquina de un muro con una columna pegada: tres vértices a pocos milímetros unos de otros.
  const b = new VectorBuilder(0.01);
  b.addPart({ v: [{ x: 0, y: 0 }, { x: 100, y: 0 }] });
  b.addPart({ v: [{ x: 100, y: 0 }, { x: 100, y: 80 }] });
  b.addPart({ v: [{ x: 101, y: 1 }, { x: 104, y: 1 }, { x: 104, y: 4 }, { x: 101, y: 4 }], closed: true });
  const v = b.finish({ minX: -10, minY: -10, maxX: 120, maxY: 100 });
  const q = { modes: { ...ALL_SNAPS, nearest: false, perpendicular: false, midpoint: false }, radius: 3 };

  it('devuelve todos los puntos del radio, del mejor al peor, sin repetir el extremo compartido', () => {
    const list = snapCandidates(v, { x: 100.4, y: 0.3 }, q);
    expect(list.map((h) => [h.x, h.y])).toEqual([
      [100, 0],
      [101, 1],
    ]);
    expect(list[0].kind).toBe('endpoint');
    // el mejor es el que entrega snapPoint
    expect(snapPoint(v, { x: 100.4, y: 0.3 }, q)).toMatchObject({ x: 100, y: 0 });
    // más cerca de la columna, gana su esquina
    expect(snapCandidates(v, { x: 100.9, y: 0.9 }, q)[0]).toMatchObject({ x: 101, y: 1 });
  });

  it('dos puntos que en pantalla no se distinguen cuentan como uno', () => {
    expect(snapCandidates(v, { x: 100.4, y: 0.3 }, { ...q, merge: 2 })).toHaveLength(1);
  });

  it('los trazos descartados (líneas finas) no enganchan', () => {
    const skip = new Uint8Array(v.pathCount);
    skip[2] = 1;
    expect(snapCandidates(v, { x: 100.9, y: 0.9 }, { ...q, skipPath: skip }).map((h) => [h.x, h.y])).toEqual([[100, 0]]);
  });
});

describe('leyenda del plano de sustento', () => {
  const sheet = (id: string): Sheet => ({ id, fileId: 'f', kind: 'pdf', name: id, page: 1, w: 1000, h: 700, scales: [{ id: 'e', name: '1:50', mPerUnit: mPerUnitFromRatio(50), source: 'ratio', ratio: 50 }], activeScaleId: 'e' });
  const k = mPerUnitFromRatio(50);
  const line = (id: string, sheetId: string, partidaId: string, meters: number, extra: Partial<Measurement> = {}): Measurement => ({ id, partidaId, sheetId, scaleId: 'e', kind: 'line', parts: [{ v: [{ x: 0, y: 0 }, { x: meters / k, y: 0 }] }], label: '', times: 1, deduct: false, createdAt: 0, ...extra });
  const muro: Partida = { id: 'p1', code: '01', name: 'Muro', unit: 'm²', base: 'L', use: { alto: true }, alto: 2.4, color: '#e5484d' };
  const zocalo: Partida = { id: 'p2', code: '02', name: 'Contrazócalo', unit: 'm', base: 'L', use: {}, color: '#2f7de1' };
  const project: Project = {
    ...emptyProject('Casa'),
    sheets: [sheet('A-01'), sheet('A-02')],
    partidas: [muro, zocalo],
    measurements: [line('m1', 'A-01', 'p1', 3.2), line('m2', 'A-01', 'p1', 1, { deduct: true, alto: 2.1 }), line('m3', 'A-02', 'p1', 5), line('m4', 'A-02', 'p2', 4.355)],
  };

  it('suma por partida solo lo medido en esa lámina, con el mismo redondeo que la hoja', () => {
    const a1 = sheetLegend(project, project.sheets[0]);
    expect(a1.map((r) => [r.partida.code, r.count, r.total])).toEqual([['01', 2, 5.58]]);
    const a2 = sheetLegend(project, project.sheets[1]);
    expect(a2.map((r) => [r.partida.code, r.count, r.total])).toEqual([
      ['01', 1, 12],
      ['02', 1, 4.36],
    ]);
    // las leyendas de todas las láminas suman lo mismo que la hoja de metrados
    const hoja = buildSheet(project);
    expect(a1[0].total + a2[0].total).toBeCloseTo(hoja[0].total, 10);
    expect(buildRow(project.measurements[1], muro, project.sheets[0], 2).parcial).toBe(-2.1);
  });
});
