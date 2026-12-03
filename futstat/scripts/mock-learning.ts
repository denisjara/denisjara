/**
 * learning.json de prueba (public/mock-data): registro en vivo sintético pero coherente (marcadores simulados con
 * Poisson, cuotas con margen, partidos pendientes), backtest reconstruido por semanas, tres rondas de autoajuste y builds
 * casi horarios con algún hueco (8 días de registro; `buildDays` lo acorta). Se construye con las MISMAS funciones que el build (pipeline/learning/publish.ts), así
 * que pasa el validador igual que la salida real. Cubre a propósito los casos límite del contrato:
 *  - predicciones ANULADAS: cerradas (aplazado, cancelado, reprogramado) y sin resultado 7+ días después del inicio;
 *  - la semana en curso (`partial`), porque `now` cae a mitad de semana;
 *  - un parámetro que ya no está en el registro (MOCK_REMOVED_PARAM) en una ronda antigua y en el historial;
 *  - un aspirante con mejora significativa en su objetivo pero vetado por empeorar otra métrica (r-mock-1);
 *  - rondas con una adopción (r-mock-2), sin ninguna (r-mock-1) y con la del parámetro retirado (r-mock-0).
 *
 * `empty: true` reproduce el arranque: registro vacío, sin rondas y solo con el backtest.
 */
import type { LearningFile } from '../src/types/data';
import { mulberry32, outcomeProbs, overUnder, poissonPmf, samplePoisson, scoreMatrix } from '../src/lib/models';
import { TUNABLE_PARAMS, type ParamsFile } from '../pipeline/learning/params';
import type { TuningRound } from '../pipeline/learning/autotune';
import { LEDGER_STAT_LINES, RESCHEDULED_REASON, type LedgerRecord } from '../pipeline/learning/ledger';
import { buildLearningFile } from '../pipeline/learning/publish';
import type { ScoredItem } from '../pipeline/learning/track';

const DAY = 86_400_000;
const H = 3_600_000;

function poissonOver(lambda: number, line: number): number {
  let c = 0;
  for (let k = 0; k <= Math.floor(line); k++) c += poissonPmf(k, lambda);
  return Math.min(1, Math.max(0, 1 - c));
}

const r6 = (x: number) => Math.round(x * 1e6) / 1e6;

interface SynthMatch {
  t: number;
  lh: number;
  la: number;
  /** goles reales (con λ "verdaderos" algo distintos de los del modelo) */
  hg: number;
  ag: number;
  corners: number;
  cards: number;
  odds?: [number, number, number];
}

function synth(rng: () => number, t: number): SynthMatch {
  const lh = 0.8 + rng() * 1.4;
  const la = 0.6 + rng() * 1.1;
  const th = lh * (0.85 + rng() * 0.3);
  const ta = la * (0.85 + rng() * 0.3);
  const m: SynthMatch = { t, lh, la, hg: samplePoisson(th, rng), ag: samplePoisson(ta, rng), corners: samplePoisson(9.6, rng), cards: samplePoisson(4.1, rng) };
  if (rng() < 0.7) {
    const p = outcomeProbs(scoreMatrix(th, ta, -0.05));
    const margin = 1.05 + rng() * 0.03;
    m.odds = [p.home, p.draw, p.away].map((x) => Math.round((1 / (x * margin)) * 100) / 100) as [number, number, number];
  }
  return m;
}

function recordOf(id: string, m: SynthMatch, version: string, now: number, settled: boolean): LedgerRecord {
  const mat = scoreMatrix(m.lh, m.la, -0.05);
  const p = outcomeProbs(mat);
  const recordedAt = new Date(Math.min(m.t - 2 * H, now - H)).toISOString();
  const rec: LedgerRecord = {
    matchId: id,
    compId: ['laliga', 'premier', 'seriea', 'brasileirao', 'champions'][Number(id) % 5],
    kickoff: new Date(m.t).toISOString(),
    home: `Local ${id}`,
    away: `Visitante ${id}`,
    firstRecordedAt: new Date(Math.min(m.t - 6 * DAY, Date.parse(recordedAt))).toISOString(),
    recordedAt,
    updates: 12,
    modelVersion: version,
    pred: {
      p: [r6(p.home), r6(p.draw), r6(1 - r6(p.home) - r6(p.draw))],
      lambda: [r6(m.lh), r6(m.la)],
      goals: { '1.5': r6(overUnder(mat, 1.5).over), '2.5': r6(overUnder(mat, 2.5).over), '3.5': r6(overUnder(mat, 3.5).over) },
      btts: r6((1 - Math.exp(-m.lh)) * (1 - Math.exp(-m.la))),
      stats: {
        corners: { exp: 9.6, over: Object.fromEntries(LEDGER_STAT_LINES.corners.map((l) => [String(l), r6(poissonOver(9.6, l))])) },
        cards: { exp: 4.1, over: Object.fromEntries(LEDGER_STAT_LINES.cards.map((l) => [String(l), r6(poissonOver(4.1, l))])) },
      },
    },
  };
  if (m.odds) rec.market = { provider: 'Casa de prueba', home: m.odds[0], draw: m.odds[1], away: m.odds[2] };
  if (settled) rec.result = { at: new Date(m.t + 3 * H).toISOString(), hg: m.hg, ag: m.ag, corners: m.corners, cards: m.cards };
  return rec;
}

/** Parámetro que estuvo en el registro y ya no está (probado en r-mock-0 y en el historial; su etiqueta es el id). */
export const MOCK_REMOVED_PARAM = 'props.minutesN';

interface RoundOpts {
  /** adopta el primer aspirante (al alza) del primer parámetro de la ronda */
  adopt?: boolean;
  /** el primer aspirante (al alza) del primer parámetro mejora su objetivo, pero empeora otra métrica: rechazado */
  veto?: boolean;
  /** añade (y adopta) un aspirante de MOCK_REMOVED_PARAM, retirado después del registro */
  removed?: { from: number; to: number };
}

function round(id: string, at: number, slot: number, opts: RoundOpts = {}): TuningRound {
  const params = TUNABLE_PARAMS.filter((p) => p.slot === slot);
  const tested: TuningRound['tested'] = [];
  for (const p of params) {
    const i = p.grid.indexOf(p.codeDefault);
    for (const to of [p.grid[i - 1], p.grid[i + 1]].filter((x): x is number => x !== undefined)) {
      const first = p === params[0] && to === p.grid[i + 1];
      const good = !!opts.adopt && first;
      const vetoed = !!opts.veto && first;
      const noData = p.segment !== undefined;
      if (vetoed && !noData) {
        tested.push({
          paramId: p.id,
          from: p.codeDefault,
          to,
          target: p.target.join(' + '),
          select: { delta: -0.00036, ciLow: -0.00058, ciHigh: -0.00014, n: 1488, ciHighAdj: -0.00003, adjQ: 0.995 },
          fresh: { delta: -0.00021, ciLow: -0.0008, ciHigh: 0.00038, n: 231 },
          worse: ['Goleador Brier (selección)'],
          decision: 'rechazado',
          reason: 'empeora significativamente: Goleador Brier (selección)',
        });
        continue;
      }
      tested.push({
        paramId: p.id,
        from: p.codeDefault,
        to,
        target: p.target.join(' + '),
        select: noData ? { delta: NaN, ciLow: NaN, ciHigh: NaN, n: 2 } : good ? { delta: -0.00041, ciLow: -0.00062, ciHigh: -0.00019, n: 1488 } : { delta: 0.00008, ciLow: -0.00005, ciHigh: 0.00021, n: 1488 },
        fresh: noData ? { delta: NaN, ciLow: NaN, ciHigh: NaN, n: 0 } : good ? { delta: -0.00033, ciLow: -0.0009, ciHigh: 0.00025, n: 231 } : { delta: 0.00011, ciLow: -0.0002, ciHigh: 0.0004, n: 231 },
        worse: [],
        decision: noData ? 'sin datos' : good ? 'adoptado' : 'rechazado',
        reason: noData
          ? 'sin datos: 2 partidos en la selección (mínimo 300) y 0 en la ventana fresca (mínimo 60)'
          : good
            ? 'mejora significativa en la selección y no empeora en la ventana fresca'
            : 'selección: Δ 0.00008 con IC [-0.00005; 0.00021], no es una mejora significativa',
      });
    }
  }
  if (opts.removed) {
    tested.push({
      paramId: MOCK_REMOVED_PARAM,
      from: opts.removed.from,
      to: opts.removed.to,
      target: 'Goleador Brier',
      select: { delta: -0.00052, ciLow: -0.00079, ciHigh: -0.00027, n: 1402, ciHighAdj: -0.00011, adjQ: 0.995 },
      fresh: { delta: -0.00018, ciLow: -0.0007, ciHigh: 0.00031, n: 219 },
      worse: [],
      decision: 'adoptado',
      reason: 'selección Δ -0.00052 [-0.00079; -0.00027], fresca Δ -0.00018, nada significativamente peor',
    });
  }
  const adopted = tested.filter((t) => t.decision === 'adoptado').map((t) => `${t.paramId}: ${t.from} → ${t.to}`);
  const iso = (x: number) => new Date(x).toISOString();
  return {
    id,
    at: iso(at),
    windows: { select: { from: iso(at - 63 * DAY), to: iso(at - 7 * DAY), n: 1513 }, fresh: { from: iso(at - 7 * DAY), to: iso(at), n: 237 } },
    slot,
    params: [...params.map((p) => p.id), ...(opts.removed ? [MOCK_REMOVED_PARAM] : [])],
    champion: {},
    tested,
    adopted,
    seconds: 84.2,
  };
}

/** learning.json de prueba en `now`. */
export function mockLearningFile(now: Date, opts: { empty?: boolean; seed?: number; generatedAt?: string; buildDays?: number } = {}): LearningFile {
  const rng = mulberry32(opts.seed ?? 20261203);
  const t = now.getTime();
  const records: LedgerRecord[] = [];
  let id = 900000;
  const roundAt = [t - 16 * DAY - 4 * H, t - 9 * DAY - 5 * H, t - 2 * DAY - 3 * H];
  if (!opts.empty) {
    // 5 semanas de registro en vivo (~10 partidos al día) + pendientes de los próximos 6 días
    for (let d = 35; d >= -6; d--) {
      const perDay = 6 + Math.floor(rng() * 9);
      for (let k = 0; k < perDay; k++) {
        const kt = Math.floor((t - d * DAY + (k - perDay / 2) * 1.3 * H) / 60_000) * 60_000;
        const m = synth(rng, kt);
        const version = kt < roundAt[2] ? 'a1b2c3d+base' : 'e4f5a6b+3f2c1d0e';
        records.push(recordOf(String(id++), m, version, t, kt + 2 * H < t));
      }
    }
    // anuladas (no cuentan en ninguna métrica). Con otro generador para no cambiar el resto del mock.
    const vr = mulberry32((opts.seed ?? 20261203) + 1);
    const voided = (daysAgo: number, closed?: { afterKickoffH: number; reason: string }) => {
      const kt = Math.floor((t - daysAgo * DAY) / 60_000) * 60_000;
      const rec = recordOf(String(id++), synth(vr, kt), 'a1b2c3d+base', t, false);
      if (closed) rec.closed = { at: new Date(kt + closed.afterKickoffH * H).toISOString(), reason: closed.reason };
      records.push(rec);
    };
    voided(12, { afterKickoffH: -1, reason: 'aplazado' });
    voided(4, { afterKickoffH: -2, reason: 'cancelado' });
    voided(20, { afterKickoffH: 5 * 24, reason: RESCHEDULED_REASON }); // se jugó 5 días después de congelarse
    voided(10); // sin resultado 7+ días después del inicio
    voided(15);
  }
  // backtest: 26 semanas de walk-forward
  const backtest: ScoredItem[] = [];
  for (let d = 180; d >= 1; d--) {
    const perDay = 15 + Math.floor(rng() * 10);
    for (let k = 0; k < perDay; k++) {
      const m = synth(rng, t - d * DAY + k * 0.5 * H);
      const p = outcomeProbs(scoreMatrix(m.lh, m.la, -0.05));
      const item: ScoredItem = { t: m.t, p, outcome: m.hg > m.ag ? 0 : m.hg === m.ag ? 1 : 2, hg: m.hg, ag: m.ag, over25: overUnder(scoreMatrix(m.lh, m.la), 2.5).over, btts: (1 - Math.exp(-m.lh)) * (1 - Math.exp(-m.la)) };
      if (m.odds) {
        const inv = m.odds.map((o) => 1 / o);
        const s = inv[0] + inv[1] + inv[2];
        item.market = { home: inv[0] / s, draw: inv[1] / s, away: inv[2] / s };
      }
      backtest.push(item);
    }
  }
  const log: TuningRound[] = opts.empty
    ? []
    : [round('r-mock-0', roundAt[0], 2, { removed: { from: 6, to: 9 } }), round('r-mock-1', roundAt[1], 0, { veto: true }), round('r-mock-2', roundAt[2], 1, { adopt: true })];
  // historial: la adopción del parámetro ya retirado (r-mock-0) y la de r-mock-2; las sobrescrituras activas son solo
  // las de parámetros que siguen en el registro
  const history: ParamsFile['history'] = log.flatMap((r) =>
    r.tested.filter((x) => x.decision === 'adoptado').map((x) => ({ at: r.at, paramId: x.paramId, from: x.from, to: x.to, roundId: r.id })),
  );
  const registry = new Set(TUNABLE_PARAMS.map((p) => p.id));
  const params: ParamsFile | null = opts.empty
    ? null
    : {
        version: 1,
        updatedAt: log[log.length - 1].at,
        overrides: Object.fromEntries(history.filter((h) => registry.has(h.paramId)).map((h) => [h.paramId, h.to])),
        history,
      };
  // registro de builds de `buildDays` días (por defecto 8: cubre los 7 días de la cadencia, el estado normal); con menos,
  // la página dice desde cuándo hay registro (updates.recordedSince)
  const builds: string[] = [];
  if (!opts.empty) {
    const days = opts.buildDays ?? 8;
    for (let x = t - days * DAY; x < t - 30 * 60_000; x += H * (rng() < 0.08 ? 3 : 1)) builds.push(new Date(x + Math.floor(rng() * 20) * 60_000).toISOString());
  }
  const generatedAt = opts.generatedAt ?? now.toISOString();
  return buildLearningFile({
    now,
    generatedAt,
    records,
    backtest,
    tuning: { params, log },
    active: params?.overrides ?? {},
    builds,
    dataUpdatedAt: new Date(t - 20 * 60_000).toISOString(),
  });
}
