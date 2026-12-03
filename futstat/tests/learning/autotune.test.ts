/**
 * Aprendizaje: registro de parámetros ajustables, sobrescrituras de producción (validación estricta, sin archivo =
 * valores del código), regla pre-registrada del autoajuste (cuándo toca, rotación, ventanas disjuntas, decisión) y
 * estado en disco (params.json + tuning-log.json).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MODEL } from '../../pipeline/config';
import { HALF_LIFE_DAYS, LEAGUE_PRIOR_N, PRIOR_N, buildStatContext } from '../../pipeline/analytics/projections';
import { refereeOptions } from '../../pipeline/analytics/referee';
import { propsOppShrink } from '../../pipeline/analytics/playerFactors';
import { MAIN_METRICS, PLAYER_METRICS, SEGMENTS, bootstrapByDay, runVariant, type EvalData, type MetricItem } from '../../pipeline/experiments/bench';
import { PRODUCTION_VARIANT } from '../../pipeline/experiments/types';
import { activeOverrides, modelParam, setActiveOverrides, withOverrides } from '../../pipeline/learning/overrides';
import {
  PARAMS_FILE_NAME,
  PARAM_BY_ID,
  ROTATION_SLOTS,
  TUNABLE_PARAMS,
  applyParamsFile,
  gridIndex,
  neighbours,
  readParamsFile,
  validateOverrides,
} from '../../pipeline/learning/params';
import {
  RULE,
  adjustedQuantile,
  compositeCI,
  decide,
  isDue,
  isoWeekIndex,
  nextState,
  pickBest,
  readState,
  rotationFor,
  roundId,
  roundWindows,
  runRound,
  writeState,
  type TestedChallenger,
  type TuningRound,
  type WindowEval,
} from '../../pipeline/learning/autotune';
import { SYN_CONFIGS, syntheticWorld } from '../analytics/synthetic';
import { mulberry32 } from '../../src/lib/models';

const DAY = 86_400_000;

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'futstat-learning-'));
}

afterEach(() => setActiveOverrides({}));

describe('registro de parámetros', () => {
  it('ids únicos, valor del código en su rejilla, rejillas ordenadas y acotadas', () => {
    expect(new Set(TUNABLE_PARAMS.map((p) => p.id)).size).toBe(TUNABLE_PARAMS.length);
    for (const p of TUNABLE_PARAMS) {
      expect(gridIndex(p, p.codeDefault), p.id).toBeGreaterThanOrEqual(0);
      expect(p.grid.length, p.id).toBeGreaterThanOrEqual(3);
      expect(p.grid.length, p.id).toBeLessThanOrEqual(10);
      expect(p.grid.every((v) => Number.isFinite(v) && v >= 0), p.id).toBe(true);
      // ordenada (el 0 de «sin ponderar» de players.rateHalfLifeDays solo puede ir al final, como vida media infinita)
      const body = p.grid[p.grid.length - 1] === 0 ? p.grid.slice(0, -1) : p.grid;
      for (let i = 1; i < body.length; i++) expect(body[i], p.id).toBeGreaterThan(body[i - 1]);
      expect(body.includes(0), p.id).toBe(false);
      expect(p.label.length).toBeGreaterThan(5);
      expect(p.slot).toBeGreaterThanOrEqual(0);
      expect(p.slot).toBeLessThan(ROTATION_SLOTS);
    }
  });

  it('los valores del código son los del núcleo', () => {
    const def = (id: string) => PARAM_BY_ID.get(id)!.codeDefault;
    expect(def('elo.k')).toBe(MODEL.eloK);
    expect(def('elo.homeAdv')).toBe(MODEL.eloHomeAdv);
    expect(def('dc.xi')).toBe(MODEL.dcXi);
    expect(def('stats.priorN')).toBe(PRIOR_N);
    expect(def('stats.halfLifeDays')).toBe(HALF_LIFE_DAYS);
    expect(def('stats.leaguePriorN')).toBe(LEAGUE_PRIOR_N);
    expect(def('referee.kCards')).toBe(MODEL.referee.kCards);
    expect(def('referee.kFouls')).toBe(MODEL.referee.kFouls);
    expect(def('props.oppForN')).toBe(MODEL.propsOppShrink.forN);
    expect(def('props.oppAgN')).toBe(MODEL.propsOppShrink.agN);
    expect(def('totals.s')).toBe(MODEL.totalShrink.s);
    expect(def('players.rateHalfLifeDays')).toBe(0);
  });

  it('métricas objetivo y segmentos existen en el banco; cada ronda de la rotación tiene parámetros', () => {
    const keys = new Set<string>([...MAIN_METRICS, ...PLAYER_METRICS].map((m) => m.key));
    for (const p of TUNABLE_PARAMS) {
      expect(p.target.length).toBeGreaterThan(0);
      for (const k of p.target) expect(keys.has(k), `${p.id}: ${k}`).toBe(true);
      if (p.segment) expect(SEGMENTS.some((s) => s.id === p.segment), p.id).toBe(true);
    }
    for (let s = 0; s < ROTATION_SLOTS; s++) expect(TUNABLE_PARAMS.filter((p) => p.slot === s).length).toBeGreaterThanOrEqual(2);
  });

  it('vecinos por posición en la rejilla (uno en los extremos)', () => {
    const k = PARAM_BY_ID.get('elo.k')!;
    expect(neighbours(k, 20)).toEqual([18, 23]);
    expect(neighbours(k, k.grid[0])).toEqual([k.grid[1]]);
    expect(neighbours(k, k.grid[k.grid.length - 1])).toEqual([k.grid[k.grid.length - 2]]);
    const hl = PARAM_BY_ID.get('players.rateHalfLifeDays')!;
    expect(neighbours(hl, 0)).toEqual([365]);
    expect(() => neighbours(k, 21)).toThrow();
  });
});

describe('sobrescrituras de producción', () => {
  it('validación estricta: ids desconocidos, no finitos y fuera de la rejilla se ignoran con aviso', () => {
    const { overrides, warnings } = validateOverrides({
      'elo.k': 23,
      'stats.priorN': 41, // fuera de la rejilla
      'dc.xi': 0.0005, // por debajo del mínimo
      'referee.kCards': 'veinte',
      'totals.s': null,
      'no.existe': 3,
      'stats.halfLifeDays': 150, // = valor del código: se omite sin aviso
      'props.oppForN': 9.0000000001, // tolerancia numérica: se guarda el valor exacto de la rejilla
    });
    expect(overrides).toEqual({ 'elo.k': 23, 'props.oppForN': 9 });
    expect(warnings).toHaveLength(5);
    expect(validateOverrides([1, 2]).warnings).toHaveLength(1);
    expect(validateOverrides(undefined)).toEqual({ overrides: {}, warnings: [] });
  });

  it('sin archivo: valores del código; con archivo: se activan solo los válidos', () => {
    const dir = tmpDir();
    expect(applyParamsFile(dir, () => {})).toEqual({});
    expect(activeOverrides()).toEqual({});
    expect(modelParam('elo.k', MODEL.eloK)).toBe(MODEL.eloK);
    fs.writeFileSync(
      path.join(dir, PARAMS_FILE_NAME),
      JSON.stringify({ version: 1, updatedAt: 'x', overrides: { 'stats.priorN': 32, 'referee.kFouls': 23, 'elo.k': 1e9 }, history: [{ bad: 1 }] }),
    );
    const warns: string[] = [];
    expect(applyParamsFile(dir, (m) => warns.push(m))).toEqual({ 'referee.kFouls': 23, 'stats.priorN': 32 });
    expect(warns).toHaveLength(1);
    expect(readParamsFile(dir).file?.history).toEqual([]);
    // el núcleo lee el campeón
    expect(modelParam('stats.priorN', PRIOR_N)).toBe(32);
    expect(refereeOptions()).toEqual({ kCards: MODEL.referee.kCards, kFouls: 23 });
    expect(buildStatContext([], 'x').priorN).toBe(32);
    expect(propsOppShrink()).toEqual(MODEL.propsOppShrink);
  });

  it('archivo ilegible o de otra versión: valores del código con aviso', () => {
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, PARAMS_FILE_NAME), '{ roto');
    const warns: string[] = [];
    expect(applyParamsFile(dir, (m) => warns.push(m))).toEqual({});
    fs.writeFileSync(path.join(dir, PARAMS_FILE_NAME), JSON.stringify({ version: 2, overrides: { 'elo.k': 23 } }));
    expect(applyParamsFile(dir, (m) => warns.push(m))).toEqual({});
    expect(warns).toHaveLength(2);
    expect(activeOverrides()).toEqual({});
  });

  it('withOverrides restaura las anteriores (también si falla)', () => {
    setActiveOverrides({ 'elo.k': 23 });
    expect(withOverrides({ 'elo.k': 18 }, () => modelParam('elo.k', 20))).toBe(18);
    expect(() => withOverrides({ 'elo.k': 15 }, () => { throw new Error('x'); })).toThrow();
    expect(modelParam('elo.k', 20)).toBe(23);
  });

  it('sin sobrescrituras las predicciones son las de siempre; con ellas cambian y no queda estado', () => {
    const w = syntheticWorld(11);
    const data: EvalData = { stores: w.stores, configs: SYN_CONFIGS, now: new Date(w.refDate), fingerprint: 'syn' };
    const a = runVariant(PRODUCTION_VARIANT, data);
    const b = withOverrides({ 'elo.k': 30, 'stats.priorN': 15 }, () => runVariant(PRODUCTION_VARIANT, data));
    const c = runVariant(PRODUCTION_VARIANT, data);
    const rows = (r: typeof a) => JSON.stringify([...r.rows.values()]);
    expect(rows(c)).toBe(rows(a));
    expect(rows(b)).not.toBe(rows(a));
  });
});

describe('regla pre-registrada', () => {
  const round = (at: string, extra: Partial<TuningRound> = {}): TuningRound => ({
    id: `r-${at.slice(0, 10)}`,
    at,
    windows: { select: { from: at, to: at, n: 0 }, fresh: { from: at, to: at, n: 0 } },
    slot: 0,
    params: [],
    champion: {},
    tested: [],
    adopted: [],
    seconds: 1,
    ...extra,
  });

  it('toca ronda con 7 días o más desde la última (o con --force)', () => {
    const now = new Date('2026-12-10T12:00:00Z');
    expect(isDue([], now).due).toBe(true);
    expect(isDue([round('2026-12-07T12:00:00Z')], now).due).toBe(false);
    expect(isDue([round('2026-12-07T12:00:00Z')], now, true).due).toBe(true);
    expect(isDue([round('2026-12-03T12:00:00Z')], now).due).toBe(true);
    expect(isDue([round('2026-12-03T12:00:01Z')], now).due).toBe(false);
    // la última por instante, no por orden en el archivo
    expect(isDue([round('2026-12-08T00:00:00Z'), round('2026-11-01T00:00:00Z')], now).due).toBe(false);
  });

  it('rotación por semana ISO: cada parámetro una semana de cada cuatro; misma semana, mismos parámetros', () => {
    const mon = Date.UTC(2026, 11, 7); // lunes
    expect(rotationFor(new Date(mon)).slot).toBe(rotationFor(new Date(mon + 6 * DAY + 23 * 3_600_000)).slot);
    expect(isoWeekIndex(new Date(mon + 7 * DAY))).toBe(isoWeekIndex(new Date(mon)) + 1);
    for (const start of [mon, Date.UTC(2027, 11, 27)]) {
      const seen: string[] = [];
      for (let k = 0; k < ROTATION_SLOTS; k++) seen.push(...rotationFor(new Date(start + k * 7 * DAY)).params.map((p) => p.id));
      expect(seen.sort()).toEqual(TUNABLE_PARAMS.map((p) => p.id).sort());
    }
  });

  it('ventana fresca disjunta de la selección y de las frescas anteriores (rondas irregulares y forzadas)', () => {
    let log: TuningRound[] = [];
    let t = Date.parse('2026-12-03T14:00:00Z');
    const fresh: { from: number; to: number }[] = [];
    for (const gapDays of [0, 7, 9.5, 7, 1, 30, 7]) {
      t += gapDays * DAY;
      const w = roundWindows(new Date(t), log.length ? log[log.length - 1] : undefined);
      expect(w.select.to).toBeLessThanOrEqual(w.fresh.from);
      expect(w.select.to - w.select.from).toBe((RULE.selectFromDays - RULE.selectToDays) * DAY);
      expect(w.fresh.to).toBe(t);
      for (const f of fresh) expect(f.to <= w.fresh.from || f.from >= w.fresh.to).toBe(true);
      // nada de la fresca lo vio ninguna ronda anterior (ni como selección)
      for (const r of log) expect(Date.parse(r.at)).toBeLessThanOrEqual(w.fresh.from);
      fresh.push(w.fresh);
      log = [...log, round(new Date(t).toISOString())];
    }
  });

  it('identificadores de ronda únicos', () => {
    const now = new Date('2026-12-03T12:00:00Z');
    expect(roundId(now, [])).toBe('r-2026-12-03');
    expect(roundId(now, [round('2026-12-03T01:00:00Z')])).toBe('r-2026-12-03-2');
  });

  const ev = (o: Partial<WindowEval>): WindowEval => ({ delta: -0.001, ciLow: -0.002, ciHigh: -0.0005, n: 1000, worse: [], ...o });

  it('decisión: sin datos, rechazo por IC, por la fresca y por empeorar algo; adopción', () => {
    expect(decide(ev({ n: RULE.minSelectN - 1 }), ev({})).decision).toBe('sin datos');
    expect(decide(ev({}), ev({ n: RULE.minFreshN - 1 })).decision).toBe('sin datos');
    expect(decide(ev({ n: 0, delta: NaN, ciLow: NaN, ciHigh: NaN }), ev({ n: 0, delta: NaN })).decision).toBe('sin datos');
    expect(decide(ev({ ciHigh: 0.0001 }), ev({})).decision).toBe('rechazado');
    expect(decide(ev({ ciHigh: 0 }), ev({})).decision).toBe('rechazado');
    expect(decide(ev({ delta: 0.001, ciLow: 0.0005, ciHigh: 0.002 }), ev({})).decision).toBe('rechazado');
    expect(decide(ev({}), ev({ delta: 0.00001 })).decision).toBe('rechazado');
    expect(decide(ev({}), ev({ delta: 0 })).decision).toBe('adoptado');
    expect(decide(ev({ worse: ['Tarjetas Brier (selección)'] }), ev({})).decision).toBe('rechazado');
    expect(decide(ev({}), ev({ worse: ['Goleador Brier (fresca)'] })).reason).toMatch(/Goleador/);
    expect(decide(ev({}), ev({})).decision).toBe('adoptado');
  });

  it('como mucho una adopción por parámetro: la de Δ de selección más negativo', () => {
    const t = (paramId: string, to: number, delta: number, decision: TestedChallenger['decision'] = 'adoptado'): TestedChallenger => ({
      paramId,
      from: 20,
      to,
      target: 'x',
      select: { delta, ciLow: delta - 1, ciHigh: delta / 2, n: 999 },
      fresh: { delta: -1, ciLow: -2, ciHigh: 0, n: 99 },
      worse: [],
      decision,
      reason: '',
    });
    const out = pickBest([t('elo.k', 18, -0.001), t('elo.k', 23, -0.002), t('stats.priorN', 32, -0.003), t('stats.priorN', 50, 0.1, 'rechazado')]);
    expect(out.map((x) => x.decision)).toEqual(['rechazado', 'adoptado', 'adoptado', 'rechazado']);
    expect(out[0].reason).toMatch(/otro vecino/);
  });

  it('IC compuesto: con una métrica es el bootstrap por días del banco; con varias, la media de sus Δ', () => {
    const items: MetricItem[] = [];
    const items2: MetricItem[] = [];
    for (let d = 0; d < 40; d++) {
      for (let k = 0; k < 5; k++) {
        const day = `2026-10-${String((d % 28) + 1).padStart(2, '0')}x${Math.floor(d / 28)}`;
        items.push({ day, matchId: `m${d}-${k}`, b: 0.2, v: 0.2 + Math.sin(d * 7 + k) * 0.01 - 0.001 });
        if (k < 2) items2.push({ day, matchId: `m${d}-${k}`, b: 0.5, v: 0.5 + 0.002 });
      }
    }
    const one = compositeCI([items]);
    const ref = bootstrapByDay(items.map((x) => ({ day: x.day, diff: x.v - x.b })), RULE.reps, RULE.seed);
    expect(one.delta).toBeCloseTo(ref.diff, 12);
    expect(one.ciLow).toBe(ref.lo);
    expect(one.ciHigh).toBe(ref.hi);
    expect(one.n).toBe(200);
    const two = compositeCI([items, items2, []]);
    expect(two.delta).toBeCloseTo((ref.diff + 0.002) / 2, 12);
    expect(two.ciLow).toBeLessThan(two.delta);
    expect(two.ciHigh).toBeGreaterThan(two.delta);
    expect(compositeCI([[], []]).n).toBe(0);
  });
});

describe('comparaciones múltiples (enmienda 1)', () => {
  const ev = (o: Partial<WindowEval>): WindowEval => ({ delta: -0.001, ciLow: -0.002, ciHigh: -0.0005, n: 1000, worse: [], ...o });

  it('cuantil corregido de Bonferroni y decisión: el IC 95 % por debajo de 0 ya no basta', () => {
    expect(adjustedQuantile(6)).toBeCloseTo(1 - 0.025 / 6, 12);
    expect(adjustedQuantile(1)).toBeCloseTo(0.975, 12);
    expect(adjustedQuantile(0)).toBeCloseTo(0.975, 12);
    expect(decide(ev({ ciHighAdj: 0.00001 }), ev({}))).toMatchObject({ decision: 'rechazado', reason: expect.stringMatching(/varios aspirantes/) });
    expect(decide(ev({ ciHighAdj: 0 }), ev({})).decision).toBe('rechazado');
    expect(decide(ev({ ciHighAdj: NaN }), ev({})).decision).toBe('rechazado');
    expect(decide(ev({ ciHighAdj: -0.0001 }), ev({})).decision).toBe('adoptado');
    // rondas guardadas antes de la enmienda (sin ciHighAdj): la regla original
    expect(decide(ev({}), ev({})).decision).toBe('adoptado');
    // el orden se mantiene: «sin datos» antes que la corrección
    expect(decide(ev({ n: 10, ciHighAdj: 1 }), ev({})).decision).toBe('sin datos');
  });

  it('el cuantil corregido sale del mismo bootstrap y nunca es menor que el IC alto del 95 %', () => {
    const items: MetricItem[] = [];
    for (let d = 0; d < 50; d++) for (let k = 0; k < 20; k++) items.push({ day: `d${String(d).padStart(2, '0')}`, matchId: `${d}-${k}`, b: 0.2, v: 0.2 + Math.sin(d * 13 + k * 7) * 0.01 });
    const plain = compositeCI([items]);
    const adj = compositeCI([items], RULE.reps, RULE.seed, adjustedQuantile(6));
    expect(adj).toMatchObject({ delta: plain.delta, ciLow: plain.ciLow, ciHigh: plain.ciHigh, n: plain.n });
    expect(adj.ciHighAdj!).toBeGreaterThanOrEqual(plain.ciHigh);
    expect(plain.ciHighAdj).toBeUndefined();
  });

  it('efecto nulo: un aspirante igual al campeón nunca se adopta y la tasa de falsas adopciones por ronda es baja', () => {
    // aspirante idéntico al campeón: Δ = 0 exacto en todo ⇒ IC alto = 0 ⇒ rechazado
    const same: MetricItem[] = Array.from({ length: 2000 }, (_, i) => ({ day: `d${i % 56}`, matchId: String(i), b: 0.2 + (i % 7) / 100, v: 0.2 + (i % 7) / 100 }));
    const z = compositeCI([same], RULE.reps, RULE.seed, adjustedQuantile(6));
    expect(decide({ ...z, worse: [] }, { ...compositeCI([same.slice(0, 200)]), worse: [] }).decision).toBe('rechazado');

    // rondas sintéticas de 3 parámetros × 2 vecinos con efecto verdadero 0: ruido por partido de colas pesadas +
    // efecto de día; los dos vecinos de un parámetro, negativamente correlacionados (como en una rejilla real). Sin
    // veto por métricas laterales (cota pesimista). La regla original adopta algo en ~8 % de las rondas.
    const rng = mulberry32(99);
    const gauss = () => Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());
    const windowItems = (days: number, perDay: number, tag: string) => {
      const up: MetricItem[] = [];
      const down: MetricItem[] = [];
      for (let d = 0; d < days; d++) {
        const u = gauss() * 0.0004;
        for (let k = 0; k < perDay; k++) {
          const g = u + gauss() * 0.004 * (rng() < 0.1 ? 4 : 1);
          up.push({ day: `${tag}${d}`, matchId: `${tag}${d}-${k}`, b: 0.2, v: 0.2 + g + gauss() * 0.001 });
          down.push({ day: `${tag}${d}`, matchId: `${tag}${d}-${k}`, b: 0.2, v: 0.2 - g + gauss() * 0.001 });
        }
      }
      return { up, down };
    };
    const ROUNDS = 150;
    let adoptedNew = 0;
    let adoptedOld = 0;
    const q = adjustedQuantile(6);
    for (let r = 0; r < ROUNDS; r++) {
      const tNew: TestedChallenger[] = [];
      const tOld: TestedChallenger[] = [];
      for (const paramId of ['a', 'b', 'c']) {
        const sel = windowItems(56, 27, 's');
        const fr = windowItems(7, 34, 'f');
        for (const side of ['up', 'down'] as const) {
          const s = { ...compositeCI([sel[side]], RULE.reps, RULE.seed, q), worse: [] };
          const f = { ...compositeCI([fr[side]]), worse: [] };
          const base = { paramId, from: 1, to: side === 'up' ? 2 : 0, target: '', select: s, fresh: f, worse: [], reason: '' };
          tNew.push({ ...base, decision: decide(s, f).decision });
          tOld.push({ ...base, decision: decide({ ...s, ciHighAdj: undefined }, f).decision });
        }
      }
      if (pickBest(tNew).some((t) => t.decision === 'adoptado')) adoptedNew++;
      if (pickBest(tOld).some((t) => t.decision === 'adoptado')) adoptedOld++;
    }
    // semilla fija: regla original 12/150 (8 %), con la enmienda 4/150 (2,7 %; esperado ≈ 0,5 × 6 × 0,025/6 ≈ 1,3 %)
    expect(adoptedOld / ROUNDS).toBeGreaterThan(0.05);
    expect(adoptedNew / ROUNDS).toBeLessThanOrEqual(0.04);
  }, 60_000);
});

describe('estado en disco', () => {
  it('ida y vuelta de params.json y tuning-log.json; las adopciones pasan al campeón y al historial', () => {
    const dir = tmpDir();
    const empty = readState(dir);
    expect(empty.params).toBeNull();
    expect(empty.log).toEqual([]);
    const r: TuningRound = {
      id: 'r-2026-12-03',
      at: '2026-12-03T14:00:00.000Z',
      windows: { select: { from: 'a', to: 'b', n: 1500 }, fresh: { from: 'b', to: 'c', n: 230 } },
      slot: 0,
      params: ['elo.k', 'stats.priorN'],
      champion: {},
      tested: [
        { paramId: 'elo.k', from: 20, to: 23, target: '1X2 RPS', select: { delta: -0.0002, ciLow: -0.0003, ciHigh: -0.0001, n: 1500 }, fresh: { delta: -0.0001, ciLow: -0.0004, ciHigh: 0.0002, n: 230 }, worse: [], decision: 'adoptado', reason: 'ok' },
        { paramId: 'stats.priorN', from: 40, to: 32, target: 'x', select: { delta: NaN, ciLow: NaN, ciHigh: NaN, n: 0 }, fresh: { delta: NaN, ciLow: NaN, ciHigh: NaN, n: 0 }, worse: [], decision: 'sin datos', reason: 'n' },
      ],
      adopted: ['elo.k: 20 → 23'],
      seconds: 90.5,
    };
    const s1 = nextState(null, [], r, { 'elo.k': 23 });
    writeState(s1, dir);
    const back = readState(dir);
    expect(back.overrides).toEqual({ 'elo.k': 23 });
    expect(back.params?.history).toEqual([{ at: r.at, paramId: 'elo.k', from: 20, to: 23, roundId: 'r-2026-12-03' }]);
    expect(back.params?.updatedAt).toBe(r.at);
    expect(back.log).toHaveLength(1);
    expect(back.log[0].tested[1].select.delta).toBeNull(); // NaN → null en JSON
    expect(back.log[0].adopted).toEqual(['elo.k: 20 → 23']);
    // segunda ronda sin adopciones: el campeón y su fecha no cambian; el registro crece
    const r2: TuningRound = { ...r, id: 'r-2026-12-10', at: '2026-12-10T14:00:00.000Z', tested: [], adopted: [] };
    writeState(nextState(back.params, back.log, r2, back.overrides), dir);
    const back2 = readState(dir);
    expect(back2.overrides).toEqual({ 'elo.k': 23 });
    expect(back2.params?.updatedAt).toBe(r.at);
    expect(back2.log.map((x) => x.id)).toEqual(['r-2026-12-03', 'r-2026-12-10']);
    expect(fs.readdirSync(dir).sort()).toEqual(['params.json', 'tuning-log.json']);
  });

  it('ronda completa en datos sintéticos: determinista, sin escribir nada y sin datos suficientes', () => {
    const w = syntheticWorld(7);
    const data: EvalData = { stores: w.stores, configs: SYN_CONFIGS, now: new Date(w.refDate), fingerprint: 'syn' };
    const params = [PARAM_BY_ID.get('stats.priorN')!, PARAM_BY_ID.get('elo.k')!];
    const now = new Date(w.refDate);
    const a = runRound({ now, data, champion: { 'elo.k': 23 }, log: [], params });
    const b = runRound({ now, data, champion: { 'elo.k': 23 }, log: [], params });
    const strip = (x: typeof a) => JSON.stringify({ ...x.round, seconds: 0 });
    expect(strip(a)).toBe(strip(b));
    expect(a.round.tested.map((t) => `${t.paramId} ${t.from}→${t.to}`)).toEqual(['stats.priorN 40→32', 'stats.priorN 40→50', 'elo.k 23→20', 'elo.k 23→26']);
    expect(a.round.windows.select.n).toBeGreaterThan(0);
    expect(a.round.tested.every((t) => t.decision === 'sin datos')).toBe(true); // < 300 partidos en la selección
    expect(a.newOverrides).toEqual({ 'elo.k': 23 });
    expect(activeOverrides()).toEqual({});
  }, 120_000);
});
