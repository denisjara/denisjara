/**
 * Aprendizaje: registro de parámetros ajustables, sobrescrituras de producción (validación estricta, sin archivo =
 * valores del código), regla pre-registrada del autoajuste (cuándo toca, rotación, ventanas disjuntas, decisión) y
 * estado en disco (params.json + tuning-log.json).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MODEL } from '../../pipeline/config';
import { HALF_LIFE_DAYS, LEAGUE_PRIOR_N, PRIOR_N, buildStatContext } from '../../pipeline/analytics/projections';
import { refereeOptions } from '../../pipeline/analytics/referee';
import { propsOppShrink } from '../../pipeline/analytics/playerFactors';
import {
  MAIN_METRICS,
  PLAYER_METRICS,
  SEGMENTS,
  bootstrapByDay,
  runVariant,
  windowPairs,
  type EvalData,
  type MatchInfo,
  type MetricItem,
  type PredRow,
  type WindowSpec,
} from '../../pipeline/experiments/bench';
import { PRODUCTION_VARIANT } from '../../pipeline/experiments/types';
import { activeOverrides, modelParam, setActiveOverrides, withOverrides } from '../../pipeline/learning/overrides';
import {
  PARAMS_FILE_NAME,
  PARAM_BY_ID,
  ROTATION_SLOTS,
  TUNABLE_PARAMS,
  TUNING_LOG_FILE_NAME,
  applyParamsFile,
  gridIndex,
  neighbours,
  readParamsFile,
  validateOverrides,
} from '../../pipeline/learning/params';
import {
  RULE,
  adjustedIndex,
  adjustedQuantile,
  compositeCI,
  decide,
  evalWindow,
  isDue,
  isoWeekIndex,
  nextState,
  pickBest,
  readState,
  readTuningLogChecked,
  rotationFor,
  roundId,
  roundWindows,
  runRound,
  writeState,
  targetText,
  type TestedChallenger,
  type TuningRound,
  type WindowEval,
} from '../../pipeline/learning/autotune';
import { modelParameters } from '../../pipeline/publish/methodology';
import type { BuildContext } from '../../pipeline/publish/context';
import { main as autotuneMain, parseArgs, swallowedByNpm } from '../../scripts/autotune';
import { checkLearningDir } from '../../scripts/check-store';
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
    expect(validateOverrides(undefined)).toEqual({ overrides: {}, warnings: [], invalid: [] });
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

  it('como mucho una adopción por RONDA (enmienda 2): la de Δ de selección más negativo de todos los parámetros', () => {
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
    expect(out.map((x) => x.decision)).toEqual(['rechazado', 'rechazado', 'adoptado', 'rechazado']);
    expect(out[0].reason).toMatch(/un cambio por ronda \(enmienda 2\) y stats\.priorN 20 → 32/);
    expect(out[1].reason).toMatch(/un cambio por ronda/);
    expect(out[3].reason).toBe(''); // lo que ya estaba rechazado no se toca
    // mismo parámetro: el motivo es el otro vecino
    const same = pickBest([t('elo.k', 18, -0.003), t('elo.k', 23, -0.002)]);
    expect(same.map((x) => x.decision)).toEqual(['adoptado', 'rechazado']);
    expect(same[1].reason).toMatch(/otro vecino \(18\)/);
    // empate exacto en Δ: decide el id del parámetro y luego el valor (determinista, sin depender del orden de entrada)
    const tie = pickBest([t('stats.priorN', 32, -0.002), t('elo.k', 23, -0.002), t('elo.k', 18, -0.002)]);
    expect(tie.map((x) => `${x.paramId}→${x.to} ${x.decision}`)).toEqual(['stats.priorN→32 rechazado', 'elo.k→23 rechazado', 'elo.k→18 adoptado']);
    // sin nada que pase: no cambia nada
    expect(pickBest([t('elo.k', 18, 0.1, 'rechazado'), t('elo.k', 23, NaN, 'sin datos')]).map((x) => x.decision)).toEqual(['rechazado', 'sin datos']);
    // nunca más de una adopción, sea cual sea la mezcla
    const rng = mulberry32(5);
    for (let k = 0; k < 200; k++) {
      const list = Array.from({ length: 1 + Math.floor(rng() * 8) }, (_, i) => t(['a', 'b', 'c'][i % 3], i, -rng() / 100, rng() < 0.5 ? 'adoptado' : 'rechazado'));
      const before = list.filter((x) => x.decision === 'adoptado').length;
      const after = pickBest(list).filter((x) => x.decision === 'adoptado').length;
      expect(after).toBe(Math.min(1, before));
    }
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
    // semilla fija: regla original 12/150 (8 %); con la enmienda 1, 4/150 con el índice ⌊q·(R − 1)⌋ de antes y 2/150
    // (1,3 %) con el ⌈q·(R − 1)⌉ de la enmienda 2 (esperado ≈ 0,5 × 6 × 0,025/6 ≈ 1,3 %)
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

describe('enmienda 2: límite corregido con el estadístico de orden por arriba', () => {
  /** Réplicas ordenadas del bootstrap por días de UNA métrica (el mismo sorteo que compositeCI). */
  const replicates = (items: readonly MetricItem[], reps: number = RULE.reps, seed: number = RULE.seed): number[] => {
    const days = [...new Set(items.map((x) => x.day))].sort();
    const idx = new Map(days.map((d, i) => [d, i]));
    const s = new Float64Array(days.length);
    const c = new Float64Array(days.length);
    for (const x of items) {
      s[idx.get(x.day)!] += x.v - x.b;
      c[idx.get(x.day)!] += 1;
    }
    const rng = mulberry32(seed);
    const res: number[] = [];
    for (let r = 0; r < reps; r++) {
      let ss = 0;
      let cc = 0;
      for (let j = 0; j < days.length; j++) {
        const i = Math.floor(rng() * days.length);
        ss += s[i];
        cc += c[i];
      }
      res.push(cc > 0 ? ss / cc : 0);
    }
    return res.sort((a, b) => a - b);
  };

  it('índices: con 1.000 réplicas y m = 6, la 996.ª (99,6 %); nunca quedan más réplicas por encima que 0,025/m de ellas', () => {
    expect(adjustedIndex(adjustedQuantile(6), 1000)).toBe(995);
    expect(adjustedIndex(adjustedQuantile(5), 1000)).toBe(995);
    expect(adjustedIndex(adjustedQuantile(4), 1000)).toBe(993);
    expect(adjustedIndex(adjustedQuantile(3), 1000)).toBe(991);
    expect(adjustedIndex(adjustedQuantile(1), 1000)).toBe(975);
    for (let m = 1; m <= 12; m++) {
      for (const reps of [200, 1000, 5000]) {
        const i = adjustedIndex(adjustedQuantile(m), reps);
        expect(reps - 1 - i, `m=${m} R=${reps}`).toBeLessThanOrEqual(Math.floor((RULE.familyAlpha / m) * reps + 1e-9));
      }
    }
    // productos enteros: sin saltos por el redondeo binario; acotado a las réplicas
    expect(adjustedIndex(0.5, 3)).toBe(1);
    expect(adjustedIndex(1, 1000)).toBe(999);
    expect(adjustedIndex(0, 1000)).toBe(0);
  });

  it('compositeCI devuelve exactamente la réplica 996.ª (adjOrder) y la decisión cambia frente a la 995.ª de antes', () => {
    const items: MetricItem[] = [];
    for (let d = 0; d < 56; d++) {
      for (let k = 0; k < 27; k++) items.push({ day: `d${String(d).padStart(2, '0')}`, matchId: `${d}-${k}`, b: 0.2, v: 0.2 + Math.sin(d * 13 + k * 7) * 0.01 + Math.cos(d * 3) * 0.002 });
    }
    const res = replicates(items);
    const plain = compositeCI([items]);
    expect(plain.ciHigh).toBe(res[974]); // el IC 95 % no cambia (como bootstrapByDay del banco)
    expect(plain.adjOrder).toBeUndefined();
    const adj = compositeCI([items], RULE.reps, RULE.seed, adjustedQuantile(6));
    expect(adj.ciHighAdj).toBe(res[995]);
    expect(adj.adjOrder).toBe(996);
    expect(res.filter((x) => x > adj.ciHighAdj!).length).toBeLessThanOrEqual(4);
    // todos los Δ desplazados para que el 0 quede entre la réplica 995.ª y la 996.ª
    expect(res[995]).toBeGreaterThan(res[994]);
    const mid = (res[994] + res[995]) / 2;
    const shifted = items.map((x) => ({ ...x, v: x.v - mid }));
    const sel: WindowEval = { ...compositeCI([shifted], RULE.reps, RULE.seed, adjustedQuantile(6)), worse: [] };
    expect(sel.ciHigh).toBeLessThan(0);
    expect(sel.ciHighAdj!).toBeGreaterThan(0); // con la 995.ª (regla anterior) quedaba por debajo de 0 y se adoptaba
    const fresh: WindowEval = { delta: -0.001, ciLow: -0.002, ciHigh: 0, n: 200, worse: [] };
    expect(decide(sel, fresh)).toMatchObject({ decision: 'rechazado', reason: expect.stringMatching(/varios aspirantes/) });
  });
});

describe('enmienda 2: totals.s se mide solo donde actúa', () => {
  it('registro: segmento «sin-linea-goles» = sin línea de goles de la casa y fuera de las copas nacionales', () => {
    const p = PARAM_BY_ID.get('totals.s')!;
    expect(p.segment).toBe('sin-linea-goles');
    const seg = SEGMENTS.find((s) => s.id === 'sin-linea-goles')!;
    const info = (kind: MatchInfo['kind']) => ({ kind }) as MatchInfo;
    const row = (mt: boolean) => ({ mt }) as PredRow;
    expect(seg.test(info('league'), row(false))).toBe(true);
    expect(seg.test(info('continental'), row(false))).toBe(true);
    expect(seg.test(info('cup'), row(false))).toBe(false);
    expect(seg.test(info('league'), row(true))).toBe(false);
    expect(targetText(p)).toMatch(/segmento Sin línea de goles/);
  });

  it('datos sintéticos: fuera del segmento el aspirante no cambia nada y n cuenta solo los partidos del segmento', () => {
    const w = syntheticWorld(7);
    // todo como temporada actual (se predicen también las copas) y cuotas en parte de la liga A: con línea de goles
    // (fuera del segmento) y solo 1X2 (dentro)
    let k = 0;
    for (const st of w.stores) {
      for (const m of st.matches) {
        m.currentSeason = true;
        if (m.compId !== 'liga-a' || m.status !== 'finished') continue;
        k++;
        if (k % 4 === 0) m.odds = { provider: 'X', home: 2.2, draw: 3.3, away: 3.4, totalLine: 2.5, over: 1.9, under: 1.95 };
        else if (k % 4 === 1) m.odds = { provider: 'X', home: 2.2, draw: 3.3, away: 3.4 };
      }
    }
    const data: EvalData = { stores: w.stores, configs: SYN_CONFIGS, now: new Date(w.refDate), fingerprint: 'syn' };
    const p = PARAM_BY_ID.get('totals.s')!;
    const champion = runVariant(PRODUCTION_VARIANT, data);
    const infos = champion.infos!;
    const parts = { ratings: !p.affects.ratings, dc: !p.affects.dc, stats: !p.affects.stats, players: !p.affects.players };
    const run = withOverrides({ 'totals.s': 0.8 }, () => runVariant(PRODUCTION_VARIANT, data, { infos, reuse: champion, reuseParts: parts }));
    const all: WindowSpec = { name: 'todo', label: 'todo', from: 0, to: Date.parse('2100-01-01T00:00:00Z'), season: 'any' };
    const { pairs } = windowPairs(champion, run, infos, all);
    const seg = SEGMENTS.find((s) => s.id === 'sin-linea-goles')!;
    let changed = 0;
    let inSeg = 0;
    let cups = 0;
    let withLine = 0;
    let only1x2 = 0;
    for (const x of pairs) {
      expect(x.b.mt).toBe(x.v.mt);
      if (x.b.lh !== x.v.lh || x.b.la !== x.v.la) {
        changed++;
        expect(seg.test(x.i, x.b), x.i.id).toBe(true);
      }
      if (seg.test(x.i, x.b)) inSeg++;
      if (x.i.kind === 'cup') cups++;
      if (x.b.mt) withLine++;
      else if (x.b.mk) only1x2++;
    }
    expect(cups).toBeGreaterThan(0);
    expect(withLine).toBeGreaterThan(10);
    expect(only1x2).toBeGreaterThan(10);
    expect(changed).toBeGreaterThan(0);
    const ev = evalWindow(p, champion, run, infos, all);
    expect(ev.n).toBe(inSeg);
    expect(ev.n).toBe(pairs.length - cups - withLine);
    // sin el segmento (como antes de la enmienda) n contaba también lo que el parámetro no puede cambiar
    expect(evalWindow({ ...p, segment: undefined }, champion, run, infos, all).n).toBe(pairs.length);
  }, 120_000);
});

describe('enmienda 2: rotación (aclaración del punto 3, sin cambio de código)', () => {
  it('turno = semanas completas desde el lunes 29-dic-2025 00:00 UTC, módulo 4, sin reiniciar con el año', () => {
    expect(isoWeekIndex(new Date('2025-12-29T00:00:00Z'))).toBe(0);
    expect(isoWeekIndex(new Date('2026-01-04T23:59:59Z'))).toBe(0);
    expect(isoWeekIndex(new Date('2026-01-05T00:00:00Z'))).toBe(1);
    const r1 = rotationFor(new Date('2026-12-03T14:22:09Z')); // r-2026-12-03, semana ISO 49
    expect(r1.slot).toBe(0);
    expect(r1.params.map((p) => p.id)).toEqual(['elo.k', 'stats.priorN', 'referee.kCards']);
    expect(rotationFor(new Date('2026-12-10T12:00:00Z')).slot).toBe(1);
    expect(isoWeekIndex(new Date('2026-12-28T12:00:00Z'))).toBe(52); // semana ISO 53 de 2026
    expect(rotationFor(new Date('2026-12-28T12:00:00Z')).slot).toBe(0);
    expect(rotationFor(new Date('2027-01-04T00:00:00Z')).slot).toBe(1);
  });
});

describe('tabla de parámetros publicada (model.json → /modelo «Configuración actual»)', () => {
  const stubCtx = {
    suite: { eloBuild: { drawParams: { drawBase: 0.28, drawScale: 400 } }, eloGoal: { a: 0.3, c: 0.1 }, dcModels: new Map() },
    refDate: '2026-12-03',
  } as unknown as BuildContext;
  const flatModel = (): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    const flat = (prefix: string, v: unknown) => {
      if (v && typeof v === 'object') for (const [sk, sv] of Object.entries(v)) flat(`${prefix}.${sk}`, sv);
      else out[prefix] = v;
    };
    for (const [k, v] of Object.entries(MODEL)) flat(k, v);
    return out;
  };
  const es = (v: number) => String(v).replace('.', ',');

  it('modelKey apunta al valor del código en MODEL; los ajustables que no viven en MODEL se publican con su id', () => {
    const flat = flatModel();
    expect(TUNABLE_PARAMS.filter((p) => p.modelKey).map((p) => p.modelKey).sort()).toEqual([
      'dcXi',
      'eloHomeAdv',
      'eloK',
      'propsOppShrink.agN',
      'propsOppShrink.forN',
      'referee.kCards',
      'referee.kFouls',
      'totalShrink.s',
    ]);
    for (const p of TUNABLE_PARAMS) {
      if (p.modelKey) expect(flat[p.modelKey], p.id).toBe(p.codeDefault);
      else expect(flat[p.id], p.id).toBeUndefined();
    }
    const out = modelParameters(stubCtx);
    for (const p of TUNABLE_PARAMS) expect(out[p.modelKey ?? p.id], p.id).toBe(p.codeDefault);
    expect(out.simIterations).toBe(MODEL.simIterations);
  });

  it('con sobrescrituras: cada fila lleva el valor que usa el build, marcado como cambiado por el autoajuste', () => {
    const ov: Record<string, number> = {
      'elo.k': 23,
      'elo.homeAdv': 70,
      'dc.xi': 0.0015,
      'referee.kCards': 40,
      'referee.kFouls': 23,
      'totals.s': 0.6,
      'props.oppForN': 9,
      'props.oppAgN': 30,
      'stats.priorN': 32,
      'stats.halfLifeDays': 125,
      'stats.leaguePriorN': 30,
      'players.rateHalfLifeDays': 365,
    };
    expect(validateOverrides(ov)).toMatchObject({ overrides: ov, warnings: [] });
    expect(Object.keys(ov).sort()).toEqual(TUNABLE_PARAMS.map((p) => p.id).sort());
    const out = withOverrides(ov, () => modelParameters(stubCtx));
    for (const p of TUNABLE_PARAMS) expect(out[p.modelKey ?? p.id], p.id).toBe(`${es(ov[p.id])} (por defecto ${es(p.codeDefault)}, cambiado por el autoajuste)`);
    expect(out.eloK).toBe('23 (por defecto 20, cambiado por el autoajuste)');
    expect(out.dcXi).toBe('0,0015 (por defecto 0,0019, cambiado por el autoajuste)');
    // son los valores que lee el núcleo
    withOverrides(ov, () => {
      expect(refereeOptions()).toEqual({ kCards: 40, kFouls: 23 });
      expect(propsOppShrink()).toEqual({ forN: 9, agN: 30 });
      expect(modelParam('elo.k', MODEL.eloK)).toBe(23);
    });
    // una sola sobrescritura: el resto sigue con el número del código
    const one = withOverrides({ 'elo.k': 23 }, () => modelParameters(stubCtx));
    expect(one.eloK).toBe('23 (por defecto 20, cambiado por el autoajuste)');
    expect(one.dcXi).toBe(MODEL.dcXi);
    expect(one['stats.priorN']).toBe(PRIOR_N);
  });
});

describe('estado ilegible: learn:tune no empieza de cero (sale con 1 sin escribir nada)', () => {
  afterEach(() => vi.restoreAllMocks());
  const quiet = () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  };
  const snapshot = (dir: string) => Object.fromEntries(fs.readdirSync(dir).sort().map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]));
  const okRound = (at: string) => ({
    id: `r-${at.slice(0, 10)}`,
    at,
    windows: { select: { from: at, to: at, n: 1 }, fresh: { from: at, to: at, n: 1 } },
    slot: 0,
    params: [],
    champion: {},
    tested: [],
    adopted: [],
    seconds: 1,
  });
  const goodParams = () => ({
    version: 1,
    updatedAt: '2026-11-26T10:00:00.000Z',
    overrides: { 'stats.priorN': 32 },
    history: [{ at: '2026-11-26T10:00:00.000Z', paramId: 'stats.priorN', from: 40, to: 32, roundId: 'r-2026-11-26' }],
  });
  const seed = (dir: string, params: unknown = goodParams(), log: unknown = [okRound('2026-11-26T10:00:00.000Z'), okRound('2026-12-03T10:00:00.000Z')]) => {
    fs.writeFileSync(path.join(dir, PARAMS_FILE_NAME), typeof params === 'string' ? params : JSON.stringify(params, null, 2));
    fs.writeFileSync(path.join(dir, TUNING_LOG_FILE_NAME), typeof log === 'string' ? log : JSON.stringify(log, null, 2));
  };

  it('readState: lo que no se puede leer o validar es un problema; un id retirado del registro, solo un aviso', () => {
    const dir = tmpDir();
    expect(readState(dir).problems).toEqual([]); // sin archivos: primera ronda, sin problemas
    seed(dir);
    expect(readState(dir)).toMatchObject({ problems: [], warnings: [], overrides: { 'stats.priorN': 32 } });
    expect(readState(dir).log).toHaveLength(2);
    seed(dir, { ...goodParams(), overrides: { 'stats.priorN': 32, 'ya.no.existe': 3 } });
    expect(readState(dir)).toMatchObject({ problems: [], overrides: { 'stats.priorN': 32 } });
    expect(readState(dir).warnings).toEqual(['parámetro desconocido «ya.no.existe»: se ignora']);
    const full = JSON.stringify([okRound('2026-11-26T10:00:00.000Z'), okRound('2026-12-03T10:00:00.000Z')]);
    seed(dir, goodParams(), full.slice(0, full.length - 40));
    expect(readTuningLogChecked(dir)).toMatchObject({ log: [], problems: [expect.stringMatching(/tuning-log\.json ilegible/)] });
    seed(dir, goodParams(), [okRound('2026-11-26T10:00:00.000Z'), { ...okRound('2026-12-03T10:00:00.000Z'), at: 'basura' }]);
    expect(readTuningLogChecked(dir)).toMatchObject({ problems: [expect.stringMatching(/1 de 2 rondas mal formadas/)] });
    expect(readTuningLogChecked(dir).log.map((r) => r.id)).toEqual(['r-2026-11-26']);
  });

  it('readState: tuning-log.json con rondas sin params.json es un problema (no se reconstruye desde los valores del código)', () => {
    const dir = tmpDir();
    const adoptedRound = {
      ...okRound('2026-11-26T10:00:00.000Z'),
      tested: [{ paramId: 'elo.k', label: 'K del Elo', from: 20, to: 23, decision: 'adoptado' }],
      adopted: ['elo.k: 20 → 23'],
    };
    fs.writeFileSync(path.join(dir, TUNING_LOG_FILE_NAME), JSON.stringify([adoptedRound, okRound('2026-12-03T10:00:00.000Z')]));
    const st = readState(dir);
    expect(st.problems).toEqual([expect.stringMatching(/params\.json falta pero tuning-log\.json registra 2 rondas \(1 con cambios adoptados\)/)]);
    expect(st.params).toBeNull();
    // check-store lo avisa (no bloquea la publicación: el build sigue con los valores del código)
    expect(checkLearningDir(dir).warnings).toEqual([expect.stringMatching(/registra 2 rondas pero falta params\.json/)]);
    expect(checkLearningDir(dir).problems).toEqual([]);
    // sin rondas, o con params.json: nada
    fs.writeFileSync(path.join(dir, TUNING_LOG_FILE_NAME), '[]');
    expect(readState(dir).problems).toEqual([]);
    expect(checkLearningDir(dir).warnings).toEqual([]);
    seed(dir);
    expect(readState(dir).problems).toEqual([]);
    expect(checkLearningDir(dir).warnings).toEqual([]);
  });

  const cases: [string, (dir: string) => void][] = [
    ['tuning-log.json truncado', (d) => seed(d, goodParams(), JSON.stringify([okRound('2026-12-03T10:00:00.000Z')]).slice(0, 60))],
    ['tuning-log.json no es una lista', (d) => seed(d, goodParams(), { rondas: [] })],
    ['una ronda mal formada', (d) => seed(d, goodParams(), [okRound('2026-11-26T10:00:00.000Z'), { id: 'r-x', at: 'basura' }])],
    ['params.json truncado', (d) => seed(d, JSON.stringify(goodParams()).slice(0, 40))],
    ['params.json de otra versión', (d) => seed(d, { ...goodParams(), version: 2 })],
    ['sobrescritura fuera de la rejilla', (d) => seed(d, { ...goodParams(), overrides: { 'stats.priorN': 41 } })],
    ['sobrescritura no numérica', (d) => seed(d, { ...goodParams(), overrides: { 'stats.priorN': '32' } })],
    ['historial con una entrada mal formada', (d) => seed(d, { ...goodParams(), history: [...goodParams().history, { bad: 1 }] })],
    // lo mismo que rechaza el validador en lo publicado (id con otro formato, ronda vacía, valores no finitos, fecha ilegible)
    ['historial con un id de parámetro no válido', (d) => seed(d, { ...goodParams(), history: [{ ...goodParams().history[0], paramId: 'Stats prior' }] })],
    ['historial con la ronda vacía', (d) => seed(d, { ...goodParams(), history: [{ ...goodParams().history[0], roundId: ' ' }] })],
    ['historial con una fecha ilegible', (d) => seed(d, { ...goodParams(), history: [{ ...goodParams().history[0], at: 'ayer' }] })],
    ['historial que no es una lista', (d) => seed(d, { ...goodParams(), history: {} })],
    ['falta overrides', (d) => seed(d, { version: 1, updatedAt: 'x', history: [] })],
    // tuning-log.json con rondas (y una adopción) pero sin params.json: el campeón y su historial se han perdido
    ['falta params.json con rondas en tuning-log.json', (d) => {
      seed(d, goodParams(), [okRound('2026-11-26T10:00:00.000Z'), { ...okRound('2026-12-03T10:00:00.000Z'), adopted: ['elo.k: 20 → 23'] }]);
      fs.rmSync(path.join(d, PARAMS_FILE_NAME));
    }],
  ];
  it.each(cases)('%s → 1 y el estado queda intacto (también con --force y en --dry-run)', async (_name, mutate) => {
    const dir = tmpDir();
    mutate(dir);
    expect(readState(dir).problems.length).toBeGreaterThan(0);
    const before = snapshot(dir);
    quiet();
    expect(await autotuneMain([`--state-dir=${dir}`, '--force'], {})).toBe(1);
    expect(await autotuneMain([`--state-dir=${dir}`, '--force', '--dry-run'], {})).toBe(1);
    expect(snapshot(dir)).toEqual(before);
  });

  it('una última ronda posterior a ahora (fecha imposible) → 1 sin escribir nada', async () => {
    const dir = tmpDir();
    seed(dir, goodParams(), [okRound('2026-11-26T10:00:00.000Z'), okRound('2099-01-01T00:00:00.000Z')]);
    const before = snapshot(dir);
    quiet();
    expect(await autotuneMain([`--state-dir=${dir}`], {})).toBe(1);
    expect(snapshot(dir)).toEqual(before);
  });

  it('con el estado sano y sin ronda pendiente: 0 sin escribir nada', async () => {
    const dir = tmpDir();
    seed(dir);
    const before = snapshot(dir);
    quiet();
    expect(await autotuneMain(['--dry-run', `--state-dir=${dir}`, '--now=2026-12-04T00:00:00Z'], {})).toBe(0);
    expect(console.log).toHaveBeenCalledWith(expect.stringMatching(/no toca ronda/));
    // también con «--opción valor» separados
    expect(await autotuneMain(['--dry-run', '--state-dir', dir, '--now', '2026-12-04T00:00:00Z'], {})).toBe(0);
    // con force=true / dry-run=true en .npmrc (npm los exporta como npm_config_*) y la orden bien escrita: no se rechaza
    const npmrc = { npm_config_force: 'true', npm_config_dry_run: 'true', npm_config_user_agent: 'npm/10.9.9' };
    expect(await autotuneMain(['--dry-run', `--state-dir=${dir}`, '--now=2026-12-04T00:00:00Z'], npmrc)).toBe(0);
    expect(console.error).not.toHaveBeenCalledWith(expect.stringMatching(/no lo recibe/));
    expect(snapshot(dir)).toEqual(before);
  });
});

describe('learn:tune: llamadas incorrectas (sale con 2 sin hacer nada)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('opciones que npm se ha quedado por faltar el «--» (npm run learn:tune --dry-run)', async () => {
    expect(swallowedByNpm({ npm_config_dry_run: 'true' })).toEqual(['--dry-run']);
    expect(swallowedByNpm({ npm_config_force: 'true', npm_config_state_dir: '/x', npm_config_now: '2027', npm_config_params: 'a', npm_config_user_agent: 'npm/10' })).toEqual([
      '--now',
      '--state-dir',
      '--params',
    ]);
    expect(swallowedByNpm({ npm_config_user_agent: 'npm/10.9.9', npm_config_cache: '/root/.npm', npm_config_loglevel: 'silent' })).toEqual([]);
    const dir = tmpDir();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await autotuneMain([], { npm_config_dry_run: 'true' })).toBe(2);
    expect(await autotuneMain([`--state-dir=${dir}`, '--force'], { npm_config_dry_run: 'true' })).toBe(2);
    expect(await autotuneMain([`--state-dir=${dir}`], { npm_config_now: '2027-03-01T00:00:00Z' })).toBe(2);
    expect(console.error).toHaveBeenCalledWith(expect.stringMatching(/npm run learn:tune -- --dry-run/));
    expect(console.error).toHaveBeenCalledWith(expect.stringMatching(/\.npmrc/));
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('configuración de npm (.npmrc o npm_config_*) sin una opción perdida: swallowedByNpm no la cuenta', () => {
    // force=true en ~/.npmrc (habitual para dependencias) no significa que faltara el «--»: perder --force es seguro.
    expect(swallowedByNpm({ npm_config_force: 'true' })).toEqual([]);
    // la misma opción llega también en los argumentos: no se ha perdido
    expect(swallowedByNpm({ npm_config_dry_run: 'true', npm_config_state_dir: '/x' }, ['--dry-run', '--state-dir=/y'])).toEqual([]);
    expect(swallowedByNpm({ npm_config_now: '2027' }, ['--dry-run', '--now', '2026-12-04T00:00:00Z'])).toEqual([]);
    expect(swallowedByNpm({ npm_config_dry_run: 'false' })).toEqual([]);
    // pero una opción de .npmrc que no llega al script sigue bloqueando (no se escribe en el estado real por sorpresa)
    expect(swallowedByNpm({ npm_config_dry_run: 'true' }, ['--state-dir=/y'])).toEqual(['--dry-run']);
  });

  it.each([
    [['dry-run']],
    [['force']],
    [['--dry-run', 'force']],
    [['--banana']],
    [['-n']],
    [['--now=2027-03-01T00:00:00Z']],
    [['--force', '--now=2027-03-01T00:00:00Z']],
    [['--params=elo.k']],
    [['--dry-run', '--params=no.existe']],
    [['--dry-run', '--now=mañana']],
    [['--dry-run', '--now']],
    [['--dry-run', '--params=']],
  ])('%j → 2', async (args) => {
    const dir = tmpDir();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await autotuneMain([...args, `--state-dir=${dir}`], {})).toBe(2);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('lectura de argumentos: «--x=v» y «--x v»; palabras sueltas y opciones desconocidas aparte; vale la primera', () => {
    expect(parseArgs(['--dry-run', '--state-dir', '/a', '--now=2026-12-04', '--params', 'elo.k,dc.xi', '--force'])).toEqual({
      opts: new Map([
        ['dry-run', ''],
        ['state-dir', '/a'],
        ['now', '2026-12-04'],
        ['params', 'elo.k,dc.xi'],
        ['force', ''],
      ]),
      unknown: [],
    });
    expect(parseArgs(['dry-run', '--dry-run', 'force', '--banana', '-n']).unknown).toEqual(['dry-run', 'force', '--banana', '-n']);
    expect(parseArgs(['--state-dir', '--dry-run']).opts.get('state-dir')).toBe('');
    expect(parseArgs(['--state-dir=/a', '--state-dir=/b']).opts.get('state-dir')).toBe('/a');
  });

  it('--state-dir vacío → 2 (nunca cae en el estado real)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await autotuneMain(['--dry-run', '--state-dir='], {})).toBe(2);
    expect(await autotuneMain(['--dry-run', '--state-dir'], {})).toBe(2);
  });
});
