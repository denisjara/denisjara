/**
 * Registro en vivo de predicciones (pipeline/learning/ledger.ts), métricas (track.ts) y learning.json (publish.ts):
 *  - regla de congelación: nada se crea después del inicio y un build posterior al inicio no cambia el registro;
 *  - liquidación a 90' (prórroga excluida como en el banco);
 *  - anuladas: cerradas (aplazado, cancelado, reprogramado) o sin resultado 7 días después; nunca entran en las métricas;
 *  - persistencia atómica por mes, meses ilegibles intactos, entradas inválidas conservadas, reloj hacia atrás y fechas
 *    lejos del reloj del sistema en solo lectura;
 *  - métricas frente a valores calculados a mano, semanas en curso;
 *  - el validador rechaza archivos incoherentes y acepta parámetros retirados del registro en rondas e historial;
 *  - integración: dos builds reales sobre el mundo sintético (ahora y +3 h).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LearningFile, MatchFile } from '../../src/types/data';
import type { MatchRecord } from '../../pipeline/types';
import {
  LATE_RECORD_REASON,
  LEDGER_HORIZON_DAYS,
  LedgerSession,
  closeAndSettle,
  codeVersion,
  isFrozen,
  loadLedger,
  modelVersionOf,
  observe,
  outcomeOf,
  paramsVersion,
  prune,
  settlementOf,
  type LedgerRecord,
} from '../../pipeline/learning/ledger';
import { bootstrapDiffByDay, isoWeek, marketProbs, scoredFromRecord, scoresOf, trendsOf, weeklyScores, type ScoredItem } from '../../pipeline/learning/track';
import { buildLearningFile, homeLearning, publicRound, roundSummaryText, updatesOf } from '../../pipeline/learning/publish';
import { TUNABLE_PARAMS } from '../../pipeline/learning/params';
import { validateLearningFile } from '../../scripts/validate-data';
import { MOCK_REMOVED_PARAM, mockLearningFile } from '../../scripts/mock-learning';
import { checkLedgerDir, shrinkProblems, summarizeStore } from '../../scripts/check-store';
import { runBuild } from '../../pipeline/build';
import { SYN_CONFIGS, TEAMS_A, TEAMS_B, scheduled, syntheticWorld } from '../analytics/synthetic';
import { mulberry32 } from '../../src/lib/models';

const H = 3_600_000;
const DAY = 86_400_000;
const NOW = new Date('2026-12-03T12:00:00Z');
const at = (ms: number) => new Date(NOW.getTime() + ms);

/** Ficha publicada mínima con lo que lee el registro. */
function matchFile(id: string, kickoff: Date, opts: { status?: MatchFile['match']['status']; home?: number; p?: [number, number, number] } = {}): MatchFile {
  const [h, d, a] = opts.p ?? [0.5, 0.3, 0.2];
  return {
    generatedAt: NOW.toISOString(),
    match: {
      id,
      compId: 'liga-a',
      compName: 'Liga A',
      date: kickoff.toISOString(),
      status: opts.status ?? 'scheduled',
      home: { id: '1', name: 'Local', short: 'LOC', abbr: 'LOC' },
      away: { id: '2', name: 'Visitante', short: 'VIS', abbr: 'VIS' },
      hasDetail: true,
      odds: { provider: 'Test', home: opts.home ?? 1.9, draw: 3.5, away: 4.4, totalLine: 2.5, over: 1.9, under: 1.95 },
      prediction: { p: { home: h, draw: d, away: a }, xgHome: 1.6, xgAway: 1.0, over25: 0.52, btts: 0.5, likelyScore: '1-0', likelyScoreProb: 0.11, confidence: 0.8 },
    },
    model: { lambdaHome: 1.6, lambdaAway: 1.0, ensemble: { home: h, draw: d, away: a }, scoreMatrix: [[0.1]] },
    markets: [
      { id: 'ou-1.5', group: 'Goles', name: 'Goles 1.5', line: 1.5, selections: [{ label: 'Más de 1.5', prob: 0.75, fairOdds: 1.33 }, { label: 'Menos de 1.5', prob: 0.25, fairOdds: 4 }] },
      { id: 'ou-2.5', group: 'Goles', name: 'Goles 2.5', line: 2.5, selections: [{ label: 'Más de 2.5', prob: 0.52, fairOdds: 1.92 }, { label: 'Menos de 2.5', prob: 0.48, fairOdds: 2.08 }] },
      { id: 'ou-3.5', group: 'Goles', name: 'Goles 3.5', line: 3.5, selections: [{ label: 'Más de 3.5', prob: 0.3, fairOdds: 3.33 }, { label: 'Menos de 3.5', prob: 0.7, fairOdds: 1.43 }] },
      { id: 'btts', group: 'Goles', name: 'Ambos marcan', selections: [{ label: 'Sí', prob: 0.5, fairOdds: 2 }, { label: 'No', prob: 0.5, fairOdds: 2 }] },
    ],
    projections: [
      {
        key: 'corners',
        label: 'Córners',
        home: 5,
        away: 4.5,
        total: 9.5,
        totalDist: Array.from({ length: 25 }, (_, k) => Math.exp(-9.5) * 9.5 ** k / [...Array(k).keys()].reduce((f, i) => f * (i + 1), 1)),
        lines: [{ line: 8.5, over: 0.6, under: 0.4 }, { line: 9.5, over: 0.48, under: 0.52 }, { line: 10.5, over: 0.36, under: 0.64 }],
      },
    ],
  } as unknown as MatchFile;
}

function finishedRecord(id: string, kickoff: Date, extra: Partial<MatchRecord> = {}): MatchRecord {
  return {
    id,
    compId: 'liga-a',
    season: 2026,
    currentSeason: true,
    date: kickoff.toISOString(),
    status: 'finished',
    home: { id: '1', name: 'Local', short: 'LOC', abbr: 'LOC' },
    away: { id: '2', name: 'Visitante', short: 'VIS', abbr: 'VIS' },
    score: { home: 2, away: 1 },
    stats: { home: { corners: 6, yellow: 2, red: 0, fouls: 12, shots: 14, shotsOnTarget: 5 }, away: { corners: 3, yellow: 1, red: 1, fouls: 10, shots: 8, shotsOnTarget: 3 } },
    ...extra,
  } as MatchRecord;
}

const V = 'abc1234+base';

describe('regla de congelación', () => {
  it('crea antes del inicio, actualiza mientras tanto y congela desde el inicio', () => {
    const recs = new Map<string, LedgerRecord>();
    const kick = at(5 * H);
    expect(observe(recs, matchFile('1', kick), NOW, V)).toBe('creado');
    const first = structuredClone(recs.get('1')!);
    expect(first).toMatchObject({ updates: 1, firstRecordedAt: NOW.toISOString(), recordedAt: NOW.toISOString(), modelVersion: V, kickoff: kick.toISOString() });
    expect(first.pred.p).toEqual([0.5, 0.3, 0.2]);
    expect(first.pred.goals).toEqual({ '1.5': 0.75, '2.5': 0.52, '3.5': 0.3 });
    expect(first.pred.stats?.corners?.over).toEqual({ '8.5': 0.6, '9.5': 0.48, '10.5': 0.36 });
    expect(first.market).toMatchObject({ home: 1.9, draw: 3.5, away: 4.4, totalLine: 2.5 });

    // una hora después, con otra predicción: se actualiza
    expect(observe(recs, matchFile('1', kick, { p: [0.55, 0.27, 0.18], home: 1.8 }), at(H), 'def5678+base')).toBe('actualizado');
    const second = structuredClone(recs.get('1')!);
    expect(second).toMatchObject({ updates: 2, firstRecordedAt: NOW.toISOString(), recordedAt: at(H).toISOString(), modelVersion: 'def5678+base' });
    expect(second.pred.p).toEqual([0.55, 0.27, 0.18]);

    // en el inicio y después: ningún build cambia nada (aunque la ficha cambie)
    for (const t of [kick, at(6 * H), at(30 * H)]) {
      expect(observe(recs, matchFile('1', kick, { p: [0.1, 0.1, 0.8], home: 9 }), t, 'zzz9999+base')).toBe('congelado');
      expect(recs.get('1')).toEqual(second);
    }
    expect(isFrozen(second, kick.getTime())).toBe(true);
  });

  it('nunca crea un registro visto por primera vez en el inicio o después, fuera del horizonte o no programado', () => {
    const recs = new Map<string, LedgerRecord>();
    expect(observe(recs, matchFile('2', NOW), NOW, V)).toBe('fuera de plazo');
    expect(observe(recs, matchFile('3', at(-H)), NOW, V)).toBe('fuera de plazo');
    expect(observe(recs, matchFile('4', at(LEDGER_HORIZON_DAYS * DAY + 60_000)), NOW, V)).toBe('fuera de plazo');
    expect(observe(recs, matchFile('5', at(2 * H), { status: 'live' }), NOW, V)).toBe('no programado');
    expect(observe(recs, matchFile('6', at(2 * H), { status: 'postponed' }), NOW, V)).toBe('no programado');
    expect(recs.size).toBe(0);
    expect(observe(recs, matchFile('7', at(LEDGER_HORIZON_DAYS * DAY - 60_000)), NOW, V)).toBe('creado');
  });

  it('un partido aplazado antes del inicio se cierra una vez y no vuelve a cambiar aunque se reprograme', () => {
    const recs = new Map<string, LedgerRecord>();
    observe(recs, matchFile('8', at(30 * H)), NOW, V);
    const store = new Map([['8', { ...finishedRecord('8', at(30 * H)), status: 'postponed', score: undefined } as unknown as MatchRecord]]);
    expect(closeAndSettle(recs, store, new Map(), at(H))).toMatchObject({ closed: 1, settled: 0 });
    const closed = structuredClone(recs.get('8')!);
    expect(closed.closed).toEqual({ at: at(H).toISOString(), reason: 'aplazado' });
    expect(observe(recs, matchFile('8', at(50 * H)), at(2 * H), V)).toBe('congelado');
    expect(closeAndSettle(recs, store, new Map(), at(3 * H))).toMatchObject({ closed: 0 });
    expect(recs.get('8')).toEqual(closed);
  });

  it('aplazado y después jugado (a la hora o en otra fecha): sigue anulado y nunca se liquida', () => {
    const recs = new Map<string, LedgerRecord>();
    observe(recs, matchFile('8b', at(30 * H)), NOW, V);
    closeAndSettle(recs, new Map([['8b', { ...finishedRecord('8b', at(30 * H)), status: 'postponed', score: undefined } as unknown as MatchRecord]]), new Map(), at(H));
    const closed = structuredClone(recs.get('8b')!);
    for (const date of [at(30 * H), at(80 * H)]) {
      expect(closeAndSettle(recs, new Map([['8b', finishedRecord('8b', date)]]), new Map(), at(100 * H))).toMatchObject({ closed: 0, rescheduled: 0, settled: 0, completed: 0 });
      expect(recs.get('8b')).toEqual(closed);
    }
    expect(outcomeOf(closed, at(100 * H).getTime())).toBe('anulado');
  });

  it('congelado y jugado a más de 6 h del inicio congelado: se anula como «reprogramado»; dentro de 6 h se liquida', () => {
    const recs = new Map<string, LedgerRecord>();
    observe(recs, matchFile('r1', at(2 * H)), NOW, V);
    observe(recs, matchFile('r2', at(2 * H)), NOW, V);
    const frozen = structuredClone(recs.get('r1')!);
    const store = new Map([
      ['r1', finishedRecord('r1', at(2 * H + 2 * DAY))], // se jugó dos días después
      ['r2', finishedRecord('r2', at(2 * H + 5 * H))], // retraso de 5 h: el mismo partido
    ]);
    expect(closeAndSettle(recs, store, new Map(), at(3 * DAY))).toMatchObject({ closed: 0, rescheduled: 1, settled: 1 });
    expect(recs.get('r1')).toEqual({ ...frozen, closed: { at: at(3 * DAY).toISOString(), reason: 'reprogramado' } });
    expect(recs.get('r2')!.result).toMatchObject({ hg: 2, ag: 1 });
    // otro build: nada cambia
    const snap = structuredClone([...recs.entries()]);
    expect(closeAndSettle(recs, store, new Map(), at(4 * DAY))).toMatchObject({ closed: 0, rescheduled: 0, settled: 0, completed: 0 });
    expect([...recs.entries()]).toEqual(snap);
  });

  it('empezó ANTES del inicio congelado y un build lo actualizó ya en juego: se anula, no se liquida como predicción previa', () => {
    // ESPN lo da «programado» a las 18:00 sin cobertura en vivo; se juega de verdad a las 13:00 (5 h antes, dentro de 6 h).
    const frozenKick = new Date('2026-12-03T18:00:00Z');
    const realKick = new Date('2026-12-03T13:00:00Z');
    const recs = new Map<string, LedgerRecord>();
    expect(observe(recs, matchFile('e1', frozenKick), new Date('2026-12-03T12:00:00Z'), V)).toBe('creado');
    // a las 14:00 (ya en juego) el almacén sigue diciendo «programado» a las 18:00: el registro se actualiza
    const inPlay = new Map([['e1', { ...finishedRecord('e1', frozenKick), status: 'scheduled', score: undefined } as unknown as MatchRecord]]);
    expect(closeAndSettle(recs, inPlay, new Map(), new Date('2026-12-03T14:00:00Z'))).toMatchObject({ closed: 0, rescheduled: 0, settled: 0 });
    expect(observe(recs, matchFile('e1', frozenKick, { p: [0.7, 0.2, 0.1] }), new Date('2026-12-03T14:00:00Z'), V)).toBe('actualizado');
    // a las 19:00 llega el final con la fecha real (13:00)
    const store = new Map([['e1', finishedRecord('e1', realKick)]]);
    expect(closeAndSettle(recs, store, new Map(), new Date('2026-12-03T19:00:00Z'))).toMatchObject({ closed: 0, rescheduled: 1, settled: 0 });
    const rec = recs.get('e1')!;
    expect(rec.result).toBeUndefined();
    expect(rec.closed).toEqual({ at: '2026-12-03T19:00:00.000Z', reason: LATE_RECORD_REASON });
    expect(outcomeOf(rec, Date.parse('2026-12-03T20:00:00Z'))).toBe('anulado');
    // otro build: nada cambia
    const snap = structuredClone(rec);
    expect(closeAndSettle(recs, store, new Map(), new Date('2026-12-04T19:00:00Z'))).toMatchObject({ rescheduled: 0, settled: 0, completed: 0 });
    expect(recs.get('e1')).toEqual(snap);

    // Control: la última actualización fue antes del inicio real (12:00 < 13:00) → se liquida con normalidad.
    const ok = new Map<string, LedgerRecord>();
    observe(ok, matchFile('e2', frozenKick), new Date('2026-12-03T12:00:00Z'), V);
    expect(closeAndSettle(ok, new Map([['e2', finishedRecord('e2', realKick)]]), new Map(), new Date('2026-12-03T19:00:00Z'))).toMatchObject({ settled: 1, rescheduled: 0 });
    expect(ok.get('e2')!.result).toMatchObject({ hg: 2, ag: 1 });

    // Un build con fecha anterior a la última actualización no lo toca; tampoco si aún no se puede liquidar (se anula igual).
    const late = new Map<string, LedgerRecord>();
    observe(late, matchFile('e3', frozenKick), new Date('2026-12-03T14:00:00Z'), V);
    const unsettleable = new Map([['e3', { ...finishedRecord('e3', realKick), score: undefined } as unknown as MatchRecord]]);
    expect(closeAndSettle(late, unsettleable, new Map(), new Date('2026-12-03T13:30:00Z'))).toMatchObject({ rescheduled: 0, settled: 0 });
    expect(late.get('e3')!.closed).toBeUndefined();
    expect(closeAndSettle(late, unsettleable, new Map(), new Date('2026-12-03T19:00:00Z'))).toMatchObject({ rescheduled: 1, settled: 0 });
    expect(late.get('e3')!.closed?.reason).toBe(LATE_RECORD_REASON);
  });

  it('cada registro es exactamente uno de: liquidado, pendiente o anulado (7 días sin resultado = anulado)', () => {
    const base = { kickoff: at(-2 * DAY).toISOString() };
    const now = NOW.getTime();
    expect(outcomeOf({ ...base, result: { at: at(-DAY).toISOString(), hg: 1, ag: 0 } }, now)).toBe('liquidado');
    expect(outcomeOf({ ...base, result: { at: at(H).toISOString(), hg: 1, ag: 0 } }, now)).toBe('pendiente'); // aún no se conocía
    expect(outcomeOf(base, now)).toBe('pendiente');
    expect(outcomeOf({ kickoff: at(-7 * DAY + H).toISOString() }, now)).toBe('pendiente');
    expect(outcomeOf({ kickoff: at(-7 * DAY - H).toISOString() }, now)).toBe('anulado');
    expect(outcomeOf({ ...base, closed: { at: at(-3 * DAY).toISOString(), reason: 'aplazado' }, result: { at: at(-DAY).toISOString(), hg: 1, ag: 0 } }, now)).toBe('anulado');
    expect(outcomeOf({ kickoff: at(DAY).toISOString() }, now)).toBe('pendiente');
  });

  it('el reloj hacia atrás no modifica un registro', () => {
    const recs = new Map<string, LedgerRecord>();
    observe(recs, matchFile('9', at(10 * H)), at(2 * H), V);
    const before = structuredClone(recs.get('9')!);
    expect(observe(recs, matchFile('9', at(10 * H), { p: [0.2, 0.2, 0.6] }), NOW, V)).toBe('reloj atrás');
    expect(recs.get('9')).toEqual(before);
  });
});

describe('liquidación a 90 minutos', () => {
  it('partido normal: goles, córners, tarjetas (amarillas + rojas), faltas, tiros y tiros a puerta', () => {
    const s = settlementOf(finishedRecord('1', NOW), new Map(), at(3 * H))!;
    expect(s).toEqual({ at: at(3 * H).toISOString(), hg: 2, ag: 1, corners: 9, cards: 4, fouls: 22, shots: 22, sot: 8 });
  });

  it('con prórroga: goles a 90\' desde los eventos y sin estadísticas; sin eventos coherentes no se liquida', () => {
    const et = finishedRecord('2', NOW, {
      statusDetail: 'Final (prórroga)',
      score: { home: 2, away: 1 },
      events: [
        { minute: 30, clock: "30'", type: 'goal', teamId: '1' },
        { minute: 80, clock: "80'", type: 'goal', teamId: '2' },
        { minute: 105, clock: "105'", type: 'goal', teamId: '1' },
      ],
    } as Partial<MatchRecord>);
    expect(settlementOf(et, new Map(), NOW)).toEqual({ at: NOW.toISOString(), hg: 1, ag: 1, extraTime: true });
    expect(settlementOf({ ...et, events: [] } as MatchRecord, new Map(), NOW)).toBeUndefined();
    expect(settlementOf({ ...et, status: 'live' } as MatchRecord, new Map(), NOW)).toBeUndefined();
  });

  it('liquida solo registros congelados, una vez, y después solo completa estadísticas que faltaban', () => {
    const recs = new Map<string, LedgerRecord>();
    observe(recs, matchFile('3', at(2 * H)), NOW, V);
    const noStats = finishedRecord('3', at(2 * H), { stats: undefined });
    // todavía no ha terminado: nada
    expect(closeAndSettle(recs, new Map([['3', { ...noStats, status: 'live' } as MatchRecord]]), new Map(), at(3 * H))).toMatchObject({ settled: 0, closed: 0 });
    // terminado sin estadísticas: se liquida el marcador a 90'
    expect(closeAndSettle(recs, new Map([['3', noStats]]), new Map(), at(4 * H))).toMatchObject({ settled: 1 });
    expect(recs.get('3')!.result).toEqual({ at: at(4 * H).toISOString(), hg: 2, ag: 1 });
    // las estadísticas llegan después (con un marcador corregido): solo se completan las estadísticas
    expect(closeAndSettle(recs, new Map([['3', finishedRecord('3', at(2 * H), { score: { home: 5, away: 5 } })]]), new Map(), at(6 * H))).toMatchObject({ settled: 0, completed: 1 });
    expect(recs.get('3')!.result).toEqual({ at: at(4 * H).toISOString(), hg: 2, ag: 1, corners: 9, cards: 4, fouls: 22, shots: 22, sot: 8 });
    expect(closeAndSettle(recs, new Map([['3', finishedRecord('3', at(2 * H))]]), new Map(), at(7 * H))).toMatchObject({ completed: 0 });
  });

  it('retención: se eliminan los registros con inicio de hace más de 400 días', () => {
    const recs = new Map<string, LedgerRecord>();
    observe(recs, matchFile('old', at(2 * H)), NOW, V);
    observe(recs, matchFile('new', at(6 * DAY)), NOW, V);
    expect(prune(recs, at(400 * DAY + 3 * H))).toBe(1);
    expect([...recs.keys()]).toEqual(['new']);
  });
});

describe('versión del modelo', () => {
  it('commit corto o «local» + huella de los parámetros («base» sin sobrescrituras)', () => {
    expect(codeVersion({ GITHUB_SHA: 'ABCDEF1234567890abcdef1234567890abcdef12' })).toBe('abcdef1');
    expect(codeVersion({ GITHUB_SHA: 'no es un sha' })).toBe('local');
    expect(paramsVersion({})).toBe('base');
    expect(paramsVersion({ 'elo.k': 23 })).toMatch(/^[0-9a-f]{8}$/);
    expect(paramsVersion({ 'elo.k': 23 })).not.toBe(paramsVersion({ 'elo.k': 18 }));
    expect(modelVersionOf({}, {})).toBe('local+base');
  });
});

describe('persistencia', () => {
  let dir: string;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'futstat-ledger-'));
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  /** Sesión con el reloj del sistema igual a la fecha del build (como un build real sin --now). */
  const session = (now: Date, extra: Partial<ConstructorParameters<typeof LedgerSession>[0]> = {}) => new LedgerSession({ dir, write: true, wallNow: now.getTime(), ...extra }, now, V);

  it('escribe por mes de inicio solo lo que cambia; un mes ilegible no se toca; reloj atrás = solo lectura', () => {
    const s1 = session(NOW);
    s1.observe(matchFile('a', at(5 * H)));
    s1.observe(matchFile('b', new Date('2027-01-02T18:00:00Z'))); // fuera del horizonte
    s1.observe(matchFile('c', at(6 * DAY)));
    s1.finish({ matchById: new Map(), linesByMatch: new Map() });
    const rep = s1.persist()!;
    expect(rep.written).toEqual(['2026-12']);
    const raw = JSON.parse(fs.readFileSync(path.join(dir, '2026-12.json'), 'utf8'));
    expect(raw.version).toBe(1);
    expect(Object.keys(raw.records).sort()).toEqual(['a', 'c']);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'builds.json'), 'utf8')).builds).toEqual([NOW.toISOString()]);
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);

    // +3 h: 'a' ya empezó (congelado y liquidado), 'c' se actualiza
    const s2 = session(at(3 * H));
    s2.observe(matchFile('a', at(5 * H)));
    s2.observe(matchFile('c', at(6 * DAY), { p: [0.4, 0.3, 0.3] }));
    s2.persist();
    const s3 = session(at(8 * H));
    s3.observe(matchFile('a', at(5 * H), { p: [0.1, 0.1, 0.8] }));
    s3.finish({ matchById: new Map([['a', finishedRecord('a', at(5 * H))]]), linesByMatch: new Map() });
    s3.persist();
    const l = loadLedger(dir);
    expect(l.records.get('a')).toMatchObject({ updates: 2, recordedAt: at(3 * H).toISOString(), result: { hg: 2, ag: 1 } });
    expect(l.records.get('a')!.pred.p).toEqual([0.5, 0.3, 0.2]);
    expect(l.records.get('c')).toMatchObject({ updates: 2 });
    expect(l.builds).toEqual([NOW.toISOString(), at(3 * H).toISOString(), at(8 * H).toISOString()]);
    expect(checkLedgerDir(dir, NOW.getTime())).toEqual({ records: 2, problems: [], warnings: [] });
    // la retención (400 días) no cuenta como pérdida: solo se cuentan los registros que el build aún conservaría
    expect(checkLedgerDir(dir, at(401 * DAY).getTime()).records).toBe(1);
    expect(checkLedgerDir(dir, at(407 * DAY).getTime()).records).toBe(0);

    // reloj hacia atrás: se lee, no se escribe
    const before = fs.readFileSync(path.join(dir, '2026-12.json'), 'utf8');
    // (con un registro aparte y --now en el pasado: el reloj del sistema va por delante y los builds cuentan)
    const back = session(at(H), { wallNow: at(8 * H + 60_000).getTime(), allowClockSkew: true });
    expect(back.writable).toBe(false);
    expect(back.summary().readOnly).toMatch(/anterior al último build/);
    // en el registro de producción, una fecha pasada lejos del reloj del sistema tampoco escribe
    expect(session(at(H), { wallNow: at(8 * H + 60_000).getTime() }).summary().readOnly).toMatch(/lejos del reloj del sistema/);
    back.observe(matchFile('d', at(2 * H)));
    expect(back.persist()).toBeUndefined();
    expect(fs.readFileSync(path.join(dir, '2026-12.json'), 'utf8')).toBe(before);

    // mes ilegible: se avisa, no se escribe y sus partidos no se registran
    fs.writeFileSync(path.join(dir, '2027-01.json'), '{roto');
    const warn: string[] = [];
    const s4 = session(new Date('2026-12-30T12:00:00Z'), { log: (m) => warn.push(m) });
    s4.observe(matchFile('e', new Date('2027-01-02T18:00:00Z')));
    s4.persist();
    expect(warn.join('\n')).toMatch(/2027-01\.json ilegible/);
    expect(fs.readFileSync(path.join(dir, '2027-01.json'), 'utf8')).toBe('{roto');
    // check-store: un mes dañado es un AVISO (no bloquea la publicación); un archivo ajeno sí es un error
    const ck = checkLedgerDir(dir, NOW.getTime());
    expect(ck.problems).toEqual([]);
    expect(ck.warnings.join('\n')).toMatch(/2027-01\.json: JSON ilegible/);
    expect(ck.records).toBe(2);
    fs.writeFileSync(path.join(dir, 'notas.txt'), 'x');
    expect(checkLedgerDir(dir, NOW.getTime()).problems.join('\n')).toMatch(/notas\.txt: archivo inesperado/);
    fs.rmSync(path.join(dir, 'notas.txt'));
    fs.rmSync(path.join(dir, '2027-01.json'));
  });

  it('check-store: los daños del registro y del autoajuste son avisos; los archivos ajenos y la pérdida real, errores', () => {
    const store = fs.mkdtempSync(path.join(os.tmpdir(), 'futstat-store-'));
    try {
      const ledger = path.join(store, 'ledger');
      const s0 = new LedgerSession({ dir: ledger, write: true, wallNow: NOW.getTime() }, NOW, V);
      for (let i = 0; i < 50; i++) s0.observe(matchFile(`m${i}`, at((i + 1) * H)));
      s0.persist();
      const before = summarizeStore(store, NOW.getTime());
      expect(before).toMatchObject({ problems: [], warnings: [] });
      expect(before.summary['ledger/'].matches).toBe(50);
      // mes y autoajuste dañados: avisos, nunca errores
      fs.writeFileSync(path.join(ledger, '2027-02.json'), '{roto');
      fs.mkdirSync(path.join(store, 'learning'));
      fs.writeFileSync(path.join(store, 'learning', 'params.json'), '[]');
      fs.writeFileSync(path.join(store, 'learning', 'tuning-log.json'), '{roto');
      const damaged = summarizeStore(store, NOW.getTime());
      expect(damaged.problems).toEqual([]);
      expect(damaged.warnings).toHaveLength(3);
      // archivo ajeno: error
      fs.writeFileSync(path.join(store, 'learning', 'otro.json'), '{}');
      expect(summarizeStore(store, NOW.getTime()).problems.join('\n')).toMatch(/learning\/otro\.json: archivo inesperado/);
      // 400 días después la poda normal no es una pérdida; borrar el mes con 50 registros sí lo es
      expect(summarizeStore(store, at(400 * DAY).getTime()).summary['ledger/'].matches).toBe(50);
      fs.rmSync(path.join(ledger, '2026-12.json'));
      const after = summarizeStore(store, NOW.getTime());
      expect(after.summary['ledger/'].matches).toBe(0);
      expect(shrinkProblems(before.summary, after.summary).join('\n')).toMatch(/registro en vivo: ha bajado de 50 a 0/);
    } finally {
      fs.rmSync(store, { recursive: true, force: true });
    }
  });

  it('entradas inválidas: se ignoran con un aviso, se conservan tal cual y su id no se vuelve a registrar', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'futstat-ledger-bad-'));
    try {
      const s0 = new LedgerSession({ dir: d, write: true, wallNow: NOW.getTime() }, NOW, V);
      s0.observe(matchFile('ok', at(5 * H)));
      s0.persist();
      const file = path.join(d, '2026-12.json');
      const month = JSON.parse(fs.readFileSync(file, 'utf8'));
      const good = month.records.ok as LedgerRecord;
      // versión con otra forma, probabilidades rotas y un mes que solo tiene basura
      month.records.v1 = { ...good, matchId: 'v1', modelVersion: 'v1' };
      month.records.badp = { ...good, matchId: 'badp', pred: { ...good.pred, p: [2, 0, 0] } };
      fs.writeFileSync(file, JSON.stringify(month));
      const junkFile = path.join(d, '2027-01.json');
      fs.writeFileSync(junkFile, JSON.stringify({ version: 1, records: { z: { matchId: 'z' } } }));
      const warn: string[] = [];
      const s1 = new LedgerSession({ dir: d, write: true, wallNow: at(H).getTime(), log: (m) => warn.push(m) }, at(H), V);
      expect([...s1.records.keys()]).toEqual(['ok']);
      expect(warn.join('\n')).toMatch(/2026-12\.json: 2 entradas? (inválidas|mal formad)/);
      s1.observe(matchFile('v1', at(6 * H))); // id bloqueado: no se pisa la entrada inválida
      s1.observe(matchFile('ok', at(5 * H), { p: [0.4, 0.3, 0.3] }));
      s1.persist();
      const after = JSON.parse(fs.readFileSync(file, 'utf8')).records;
      expect(after.v1).toEqual(month.records.v1);
      expect(after.badp).toEqual(month.records.badp);
      expect(after.ok.pred.p).toEqual([0.4, 0.3, 0.3]);
      // el mes con solo entradas inválidas no se borra ni se reescribe
      expect(JSON.parse(fs.readFileSync(junkFile, 'utf8'))).toEqual({ version: 1, records: { z: { matchId: 'z' } } });
      const ck = checkLedgerDir(d, NOW.getTime());
      expect(ck).toMatchObject({ records: 1, problems: [] });
      expect(ck.warnings).toHaveLength(2);
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('reloj: una fecha lejos del reloj del sistema solo lee; los builds futuros de builds.json se ignoran', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'futstat-ledger-clock-'));
    try {
      // build de depuración con --now dentro de 2 días: no escribe nada
      const future = new LedgerSession({ dir: d, write: true, wallNow: NOW.getTime() }, at(2 * DAY), V);
      expect(future.writable).toBe(false);
      expect(future.summary().readOnly).toMatch(/lejos del reloj del sistema/);
      future.observe(matchFile('f', at(3 * DAY)));
      expect(future.persist()).toBeUndefined();
      expect(fs.readdirSync(d)).toEqual([]);
      // un registro aparte (--ledger-dir) sí admite el desfase
      expect(new LedgerSession({ dir: d, write: true, wallNow: NOW.getTime(), allowClockSkew: true }, at(2 * DAY), V).writable).toBe(true);
      // builds.json con una marca futura (de un build anterior con --now adelantado): no bloquea los builds reales
      fs.writeFileSync(path.join(d, 'builds.json'), JSON.stringify({ version: 1, builds: [at(-H).toISOString(), at(5 * DAY).toISOString()] }));
      const warn: string[] = [];
      const real = new LedgerSession({ dir: d, write: true, wallNow: NOW.getTime(), log: (m) => warn.push(m) }, NOW, V);
      expect(real.writable).toBe(true);
      expect(warn.join('\n')).toMatch(/1 builds de builds\.json con fecha posterior/);
      real.observe(matchFile('g', at(5 * H)));
      real.persist();
      expect(loadLedger(d).builds).toEqual([at(-H).toISOString(), NOW.toISOString()]);
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Métricas
// ---------------------------------------------------------------------------

function rec(id: string, kickoff: string, p: [number, number, number], result: [number, number] | undefined, extra: Partial<LedgerRecord> = {}): LedgerRecord {
  return {
    matchId: id,
    compId: 'x',
    kickoff,
    home: 'A',
    away: 'B',
    firstRecordedAt: '2026-11-01T00:00:00.000Z',
    recordedAt: '2026-11-01T00:00:00.000Z',
    updates: 1,
    modelVersion: V,
    pred: { p, lambda: [1.5, 1], goals: { '2.5': 0.6 }, btts: 0.5 },
    ...(result ? { result: { at: kickoff, hg: result[0], ag: result[1] } } : {}),
    ...extra,
  };
}

describe('métricas (valores calculados a mano)', () => {
  const items = [
    rec('1', '2026-11-02T18:00:00Z', [0.5, 0.3, 0.2], [2, 0]), // local
    rec('2', '2026-11-03T18:00:00Z', [0.2, 0.3, 0.5], [1, 1]), // empate
    rec('3', '2026-11-10T18:00:00Z', [0.6, 0.25, 0.15], [0, 1], { market: { provider: 'T', home: 2, draw: 4, away: 4 } }), // visitante
  ].map((r) => scoredFromRecord(r)!);

  it('acierto, RPS, Brier, log-loss, más de 2,5 y ambos marcan', () => {
    const s = scoresOf(items)!;
    // RPS: ((0.5-1)²+(0.8-1)²)/2 = 0.145; ((0.2-0)²+(0.5-1)²)/2 = 0.145; ((0.6)²+(0.85)²)/2 = 0.54125
    expect(s.rps).toBeCloseTo((0.145 + 0.145 + 0.54125) / 3, 5);
    // Brier: 0.25+0.09+0.04=0.38; 0.04+0.49+0.25=0.78; 0.36+0.0625+0.7225=1.145
    expect(s.brier).toBeCloseTo((0.38 + 0.78 + 1.145) / 3, 5);
    expect(s.logLoss).toBeCloseTo((-Math.log(0.5) - Math.log(0.3) - Math.log(0.15)) / 3, 4);
    expect(s.accuracy).toBeCloseTo(1 / 3, 5); // solo el primero (argmax local)
    // más de 2,5 (p = 0,6): 2 goles no, 2 goles no, 1 gol no ⇒ Brier 0,36 y acierto 0
    expect(s.ou25).toEqual({ n: 3, brier: 0.36, accuracy: 0 });
    // ambos marcan (p = 0,5): no, sí, no ⇒ Brier 0,25; acierto: p ≥ 0,5 se lee «sí» ⇒ 1/3
    expect(s.btts).toEqual({ n: 3, brier: 0.25, accuracy: 0.33333 });
  });

  it('mercado sin margen en los mismos partidos', () => {
    const s = scoresOf(items)!;
    const mk = marketProbs(2, 4, 4)!;
    expect(mk.home + mk.draw + mk.away).toBeCloseTo(1, 9);
    expect(mk.home).toBeCloseTo(0.5, 6); // cuotas sin margen (1/2 + 1/4 + 1/4 = 1)
    // mercado (0,5; 0,25; 0,25) con victoria visitante: ((0,5)² + (0,75)²)/2 = 0,40625
    expect(s.market).toEqual({ n: 1, rps: 0.40625, accuracy: 0, modelRps: 0.54125, modelAccuracy: 0 });
  });

  it('semanas ISO, de la más reciente a la más antigua', () => {
    expect(isoWeek(Date.parse('2026-11-02T18:00:00Z'))).toBe('2026-W45');
    expect(isoWeek(Date.parse('2027-01-01T12:00:00Z'))).toBe('2026-W53');
    expect(isoWeek(Date.parse('2026-01-01T12:00:00Z'))).toBe('2026-W01');
    const w = weeklyScores(items);
    expect(w.map((x) => [x.week, x.from, x.to, x.n])).toEqual([
      ['2026-W46', '2026-11-09', '2026-11-15', 1],
      ['2026-W45', '2026-11-02', '2026-11-08', 2],
    ]);
    // semana en curso: `partial` solo si no había terminado en la fecha de referencia; from/to siguen siendo la semana entera
    const mid = weeklyScores(items, 26, Date.parse('2026-11-12T00:00:00Z'));
    expect(mid.map((x) => [x.week, x.from, x.to, x.partial])).toEqual([
      ['2026-W46', '2026-11-09', '2026-11-15', true],
      ['2026-W45', '2026-11-02', '2026-11-08', undefined],
    ]);
    expect(weeklyScores(items, 26, Date.parse('2026-11-16T00:00:00Z')).every((x) => x.partial === undefined)).toBe(true);
  });

  it('tendencia: «mejora» solo con el intervalo por debajo de 0 y «sin datos» con pocos partidos', () => {
    const rng = mulberry32(5);
    const mk = (t: number, good: boolean): ScoredItem => {
      const outcome = (rng() < 0.5 ? 0 : rng() < 0.5 ? 1 : 2) as 0 | 1 | 2;
      const p = good ? { home: outcome === 0 ? 0.7 : 0.15, draw: outcome === 1 ? 0.7 : 0.15, away: outcome === 2 ? 0.7 : 0.15 } : { home: 0.34, draw: 0.33, away: 0.33 };
      return { t, p, outcome, hg: 0, ag: 0 };
    };
    const now = Date.parse('2026-12-01T00:00:00Z');
    const xs: ScoredItem[] = [];
    for (let d = 1; d <= 56; d++) for (let k = 0; k < 5; k++) xs.push(mk(now - d * DAY + k * H, d <= 28));
    const [rps, vsMarket] = trendsOf(xs, now);
    expect(rps.verdict).toBe('mejora');
    expect(rps.ciHigh!).toBeLessThan(0);
    expect(rps.recent.n).toBe(140);
    expect(vsMarket.verdict).toBe('sin datos');
    expect(vsMarket.diff).toBeUndefined();
    expect(validateLearningFile({ ...mockLearningFile(NOW), live: { ...mockLearningFile(NOW).live, trend: [rps, vsMarket] } })).toEqual([]);
    const ci = bootstrapDiffByDay([{ day: 'a', v: 1 }, { day: 'b', v: 1 }], [{ day: 'c', v: 1 }]);
    expect(ci).toEqual({ diff: 0, lo: 0, hi: 0 });
  });
});

// ---------------------------------------------------------------------------
// learning.json y validador
// ---------------------------------------------------------------------------

describe('learning.json', () => {
  it('datos de prueba completos y vacíos pasan el validador; la portada resume lo mismo', () => {
    const full = mockLearningFile(NOW);
    expect(validateLearningFile(full)).toEqual([]);
    expect(full.live.settled).toBeGreaterThan(200);
    expect(full.live.pending).toBeGreaterThan(0);
    expect(full.live.weeks.length).toBeGreaterThanOrEqual(5);
    expect(full.backtest.weeks.length).toBe(26);
    expect(full.tuning.rounds.map((r) => [r.id, r.adopted.length])).toEqual([['r-mock-2', 1], ['r-mock-1', 0], ['r-mock-0', 1]]);
    expect(full.tuning.params.filter((p) => p.tuned)).toHaveLength(1);
    expect(full.updates.medianGapHours).toBeGreaterThan(0.5);
    // casos límite del contrato que el mock debe cubrir
    expect(full.live.voided).toBe(5);
    expect(full.live.settled + full.live.pending + full.live.voided).toBe(full.live.records);
    expect(full.live.weeks[0].partial).toBe(true);
    expect(full.backtest.weeks[0].partial).toBe(true);
    expect(full.live.weeks.slice(1).every((w) => w.partial === undefined)).toBe(true);
    expect(full.tuning.params.map((p) => p.id)).toEqual(TUNABLE_PARAMS.map((p) => p.id));
    expect(full.tuning.history.find((x) => x.paramId === MOCK_REMOVED_PARAM)).toMatchObject({ label: MOCK_REMOVED_PARAM, roundId: 'r-mock-0' });
    expect(full.tuning.rounds[2].tested.find((t) => t.paramId === MOCK_REMOVED_PARAM)).toMatchObject({ label: MOCK_REMOVED_PARAM, decision: 'adoptado' });
    const vetoed = full.tuning.rounds[1].tested.filter((t) => t.decision === 'rechazado' && (t.select.ciHigh ?? 0) < 0);
    expect(vetoed).toHaveLength(1);
    expect(vetoed[0].worse.length).toBeGreaterThan(0);
    expect(full.notes.join(' ')).toMatch(/resultado a 90 minutos/);
    expect(full.notes.join(' ')).toMatch(/Anuladas/);
    expect(full.notes.join(' ')).toMatch(/semana en curso/);
    const h = homeLearning(full);
    expect(h.settled).toBe(full.live.settled);
    expect(h.lastRound?.text).toMatch(/^Adoptado: .+ → .+\.$/);
    expect(h.lastRound?.text).toBe(roundSummaryText(full.tuning.rounds[0].tested));

    const empty = mockLearningFile(NOW, { empty: true });
    expect(validateLearningFile(empty)).toEqual([]);
    expect(empty.live).toMatchObject({ records: 0, settled: 0, pending: 0, voided: 0, weeks: [], byVersion: [] });
    expect(empty.live.trend.every((t) => t.verdict === 'sin datos')).toBe(true);
    expect(empty.backtest.weeks.length).toBeGreaterThan(0);
    expect(empty.tuning.rounds).toEqual([]);
    expect(empty.notes.join(' ')).toMatch(/aún no tiene partidos terminados/);
    expect(empty.notes.join(' ')).toMatch(/Todavía no se ha hecho ninguna ronda/);
    expect(homeLearning(empty)).toEqual({ settled: 0 });
  });

  it('anuladas: cuentan en records pero en ninguna métrica', () => {
    const settled = rec('s', '2026-11-30T18:00:00Z', [0.5, 0.3, 0.2], [1, 0]);
    const recs = [
      settled,
      rec('p', '2026-12-05T18:00:00Z', [0.5, 0.3, 0.2], undefined), // pendiente
      rec('a', '2026-11-29T18:00:00Z', [0.1, 0.1, 0.8], [1, 0], { closed: { at: '2026-11-29T10:00:00Z', reason: 'aplazado' } }), // cerrado (aunque tenga resultado)
      rec('r', '2026-11-28T18:00:00Z', [0.1, 0.1, 0.8], undefined, { closed: { at: '2026-11-30T21:00:00Z', reason: 'reprogramado' } }),
      rec('o', '2026-11-20T18:00:00Z', [0.1, 0.1, 0.8], undefined), // 7+ días sin resultado
    ];
    const f = buildLearningFile({ now: NOW, generatedAt: NOW.toISOString(), records: recs, backtest: [], tuning: { params: null, log: [] }, active: {}, builds: [] });
    expect(f.live).toMatchObject({ records: 5, settled: 1, pending: 1, voided: 3 });
    const only = buildLearningFile({ now: NOW, generatedAt: NOW.toISOString(), records: [settled], backtest: [], tuning: { params: null, log: [] }, active: {}, builds: [] });
    expect(f.live.totals).toEqual(only.live.totals);
    expect(f.live.weeks).toEqual(only.live.weeks);
    expect(validateLearningFile(f)).toEqual([]);
  });

  it('resumen de ronda (portada y página dicen lo mismo) y texto de la regla', () => {
    const t = (decision: 'adoptado' | 'rechazado' | 'sin datos', over: Record<string, unknown> = {}) =>
      ({ paramId: 'elo.k', label: 'Elo: K', from: 20, to: 23, fromText: '20', toText: '23', target: 'rps', select: { n: 1500, delta: 0.0001, ciLow: -0.0001, ciHigh: 0.0003 }, fresh: { n: 200, delta: 0 }, worse: [], decision, reason: '', ...over }) as LearningFile['tuning']['rounds'][number]['tested'][number];
    const sig = { select: { n: 1500, delta: -0.0004, ciLow: -0.0006, ciHigh: -0.0002 } };
    expect(roundSummaryText([t('adoptado', sig), t('rechazado')])).toBe('Adoptado: Elo: K 20 → 23.');
    expect(roundSummaryText([t('adoptado', sig), t('adoptado', { ...sig, label: 'Otro', fromText: '1', toText: '2' })])).toBe('Adoptado: Elo: K 20 → 23; Otro 1 → 2.');
    expect(roundSummaryText([t('rechazado', { ...sig, worse: ['Goleador Brier (selección)'] }), t('rechazado'), t('sin datos')])).toBe(
      '1 de 3 pruebas mejoró su objetivo pero no superó las demás comprobaciones; no se cambia nada.',
    );
    expect(roundSummaryText([t('rechazado', sig), t('rechazado', sig)])).toBe('2 de 2 pruebas mejoraron su objetivo pero no superaron las demás comprobaciones; no se cambia nada.');
    expect(roundSummaryText([t('sin datos'), t('sin datos')])).toBe('Sin datos suficientes en las 2 pruebas; no se cambia nada.');
    expect(roundSummaryText([t('rechazado'), t('sin datos'), t('rechazado')])).toBe('3 pruebas, ninguna mejora significativa; no se cambia nada.');
    expect(roundSummaryText([t('rechazado')])).toBe('1 prueba, ninguna mejora significativa; no se cambia nada.');
    // la ronda del mock con el aspirante vetado
    const mock = mockLearningFile(NOW);
    expect(roundSummaryText(mock.tuning.rounds[1].tested)).toMatch(/^1 de \d+ pruebas mejoró su objetivo pero no superó las demás comprobaciones; no se cambia nada\.$/);
    // regla: primera y última línea del contrato, con las constantes
    expect(mock.tuning.rule[0]).toBe(
      `Cada 7 días como mínimo se revisan 3 de los ${TUNABLE_PARAMS.length} parámetros ajustables en una rotación fija de 4 turnos (turno = semanas completas desde el lunes 29-dic-2025, UTC, módulo 4): cada parámetro se revisa una vez cada 4 semanas.`,
    );
    expect(mock.tuning.rule.join(' ')).toMatch(/99,6 %/);
    expect(mock.tuning.rule[mock.tuning.rule.length - 1]).toBe(
      'Como mucho un cambio por ronda (enmienda 2, 3-dic-2026; antes, uno por parámetro). Aquí se muestran las últimas 12 rondas; el registro completo se guarda con los datos del proyecto.',
    );
  });

  it('el validador rechaza archivos incoherentes', () => {
    const base = mockLearningFile(NOW);
    const broken = (f: (x: LearningFile) => void) => {
      const x = structuredClone(base);
      f(x);
      return validateLearningFile(x).join('\n');
    };
    expect(broken((x) => (x.live.pending += 1))).toMatch(/settled .* pending .* records/);
    expect(broken((x) => (x.live.totals!.n += 1))).toMatch(/totals\.n/);
    expect(broken((x) => x.live.weeks.reverse())).toMatch(/semanas no ordenadas/);
    expect(broken((x) => (x.live.weeks[0].from = '2026-11-03'))).toMatch(/no es lunes/);
    expect(broken((x) => (x.live.weeks[0].rps = 1.5))).toMatch(/> 1/);
    expect(broken((x) => (x.live.weeks[0].market = { n: 10_000, rps: 0.2, accuracy: 0.5, modelRps: 0.2, modelAccuracy: 0.5 }))).toMatch(/n total/);
    expect(broken((x) => Object.assign(x.live.trend[0], { verdict: 'mejora', diff: 0.01, ciLow: -0.01, ciHigh: 0.02 }))).toMatch(/«mejora»/);
    expect(broken((x) => Object.assign(x.live.trend[0], { verdict: 'sin datos', diff: 0.01, ciLow: -0.01, ciHigh: 0.02 }))).toMatch(/«sin datos» con diferencia/);
    const adopted = (x: LearningFile) => x.tuning.rounds[0].tested.find((t) => t.decision === 'adoptado')!;
    expect(broken((x) => (adopted(x).select.ciHigh = 0.0001))).toMatch(/sin mejora significativa/);
    expect(broken((x) => (adopted(x).fresh.delta = 0.001))).toMatch(/ventana fresca peor/);
    expect(broken((x) => (adopted(x).worse = ['Córners Brier (fresca)']))).toMatch(/significativamente peores/);
    expect(broken((x) => (x.tuning.rounds[0].adopted = []))).toMatch(/adopciones/);
    expect(broken((x) => x.tuning.rounds.reverse())).toMatch(/rondas no ordenadas/);
    expect(broken((x) => (x.tuning.params[0].tuned = !x.tuning.params[0].tuned))).toMatch(/tuned/);
    expect(broken((x) => x.updates.recentBuilds.reverse())).toMatch(/recentBuilds/);
    expect(broken((x) => (x.updates.recentBuilds[0] = '2030-01-01T00:00:00Z'))).toMatch(/posterior a generatedAt|no ordenados/);
    expect(broken((x) => ((x.live as unknown as Record<string, unknown>).kind = 'reconstruido'))).toMatch(/kind/);
    expect(broken((x) => ((x.live.weeks[0] as unknown as Record<string, unknown>).accuracy = null))).toMatch(/null/);
    expect(broken((x) => (x.links[0].route = 'javascript:alert(1)'))).toMatch(/route/);
    expect(broken((x) => (x.links[0].route = '//16843009/x'))).toMatch(/route/);
    expect(broken((x) => (x.links[0].route = '/Hoy'))).toMatch(/route/);
    expect(broken((x) => ((x.live as unknown as Record<string, unknown>).voided = undefined))).toMatch(/voided/);
    expect(broken((x) => (x.live.voided += 1))).toMatch(/voided .* records/);
    expect(broken((x) => delete x.live.weeks[0].partial)).toMatch(/semana sin terminar/);
    expect(broken((x) => (x.live.weeks[1].partial = true))).toMatch(/en curso/);
    expect(broken((x) => (x.tuning.history[0].paramId = 'Elo k'))).toMatch(/paramId/);
    expect(broken((x) => (x.tuning.rounds[2].tested.find((t) => t.paramId === MOCK_REMOVED_PARAM)!.label = 'Otra'))).toMatch(/etiqueta/);
    expect(broken((x) => x.tuning.params.pop())).toMatch(/registro de parámetros/);
    expect(broken((x) => (x.updates.maxGapHours = 1e308))).toMatch(/maxGapHours/);
    // inicio del registro de builds: obligatorio, fecha válida, nunca posterior a un build publicado ni a generatedAt
    expect(broken((x) => delete (x.updates as Partial<LearningFile['updates']>).recordedSince)).toMatch(/recordedSince/);
    expect(broken((x) => (x.updates.recordedSince = 'ayer'))).toMatch(/recordedSince/);
    expect(broken((x) => (x.updates.recordedSince = x.updates.recentBuilds[1]))).toMatch(/recordedSince: posterior a un build/);
    expect(broken((x) => {
      x.updates.recentBuilds = [];
      x.updates.recordedSince = new Date(Date.parse(x.generatedAt) + 60_000).toISOString();
    })).toMatch(/recordedSince: posterior a generatedAt/);
    // anterior al build más antiguo publicado (registro de más de 48 builds): válido
    expect(broken((x) => (x.updates.recordedSince = '2026-11-01T00:00:00Z'))).toBe('');
  });

  it('updates.recordedSince: el build más antiguo del registro (este build si está vacío)', () => {
    const gen = '2026-12-03T12:00:00Z';
    const u = updatesOf(['2026-12-03T10:00:00Z', '2026-12-03T11:00:00Z'], gen, undefined, NOW);
    expect(u.recordedSince).toBe('2026-12-03T10:00:00.000Z');
    // con más de 48 builds, recentBuilds se recorta pero el registro sigue empezando en el más antiguo
    const many = Array.from({ length: 60 }, (_, i) => new Date(NOW.getTime() - (i + 1) * H).toISOString());
    const um = updatesOf(many, gen, undefined, NOW);
    expect(um.recentBuilds).toHaveLength(48);
    expect(um.recordedSince).toBe(many[59]);
    expect(Date.parse(um.recordedSince)).toBeLessThan(Date.parse(um.recentBuilds[47]));
    // registro vacío: empieza con este build
    expect(updatesOf([], gen, undefined, NOW).recordedSince).toBe('2026-12-03T12:00:00.000Z');
    // builds futuros (posteriores a now) no cuentan; basura tampoco
    expect(updatesOf(['nunca', new Date(NOW.getTime() + DAY).toISOString()], gen, undefined, NOW).recordedSince).toBe('2026-12-03T12:00:00.000Z');
    for (const f of [buildLearningFile({ now: NOW, generatedAt: gen, records: [], backtest: [], tuning: { params: null, log: [] }, active: {}, builds: many }), mockLearningFile(NOW), mockLearningFile(NOW, { buildDays: 0.5 }), mockLearningFile(NOW, { empty: true })]) {
      expect(validateLearningFile(f)).toEqual([]);
    }
    // el mock por defecto cubre los 7 días de la cadencia; con buildDays, menos
    expect(Date.parse(mockLearningFile(NOW).updates.recordedSince)).toBeLessThanOrEqual(NOW.getTime() - 7 * DAY);
    expect(Date.parse(mockLearningFile(NOW, { buildDays: 0.5 }).updates.recordedSince)).toBeGreaterThan(NOW.getTime() - DAY);
    expect(mockLearningFile(NOW, { empty: true }).updates.recordedSince).toBe(NOW.toISOString());
  });

  it('rondas del tuning-log: los NaN guardados como null se omiten y las adopciones se recalculan', () => {
    const r = publicRound({
      id: 'r-x',
      at: '2026-12-03T14:22:09.000Z',
      windows: { select: { from: '2026-10-01T00:00:00Z', to: '2026-11-26T00:00:00Z', n: 2 }, fresh: { from: '2026-11-26T00:00:00Z', to: '2026-12-03T00:00:00Z', n: 0 } },
      slot: 0,
      params: ['referee.kCards'],
      champion: {},
      tested: [
        {
          paramId: 'referee.kCards',
          from: 30,
          to: 40,
          target: 'Tarjetas',
          select: { delta: null, ciLow: null, ciHigh: null, n: 2 },
          fresh: { delta: null, ciLow: null, ciHigh: null, n: 0 },
          worse: [],
          decision: 'sin datos',
          reason: 'sin datos',
        },
      ],
      adopted: [],
      seconds: 1,
    } as unknown as Parameters<typeof publicRound>[0]);
    expect(r.tested[0].select).toEqual({ n: 2 });
    expect(r.tested[0].label).toBe('Árbitro: contracción en tarjetas');
    expect(updatesOf(['2026-12-03T10:00:00Z', '2026-12-03T11:00:00Z'], '2026-12-03T12:00:00Z', undefined, NOW)).toMatchObject({ medianGapHours: 1, maxGapHours: 1, recentBuilds: ['2026-12-03T12:00:00.000Z', '2026-12-03T11:00:00.000Z', '2026-12-03T10:00:00.000Z'] });
  });

  it('un tuning-log o un historial dañados nunca bloquean la publicación: lo que el validador rechazaría no se publica', () => {
    const win = { select: { from: '2026-10-01T00:00:00Z', to: '2026-11-26T00:00:00Z', n: 1500 }, fresh: { from: '2026-11-26T00:00:00Z', to: '2026-12-03T00:00:00Z', n: 230 } };
    const ch = (paramId: string, decision: 'adoptado' | 'rechazado', to = 23) => ({
      paramId,
      from: 20,
      to,
      target: 'rps',
      select: { delta: -0.0004, ciLow: -0.0006, ciHigh: -0.0002, n: 1500 },
      fresh: { delta: -0.0001, ciLow: -0.0005, ciHigh: 0.0003, n: 230 },
      worse: [],
      decision,
      reason: 'x',
    });
    const log = [
      { id: 'r-ok', at: '2026-12-02T10:00:00Z', windows: win, slot: 0, params: [], champion: {}, tested: [ch('elo.k', 'adoptado'), ch('elo.k', 'adoptado', 26), ch('<script>', 'rechazado'), ch('viejo.param', 'rechazado')], adopted: [], seconds: 3 },
      { id: 'r-sin-ventanas', at: '2026-11-25T10:00:00Z', windows: { select: { from: 'nunca', to: '', n: 1 } }, slot: 9, params: [], champion: {}, tested: [], adopted: [], seconds: 1 },
      { id: '', at: '2026-11-18T10:00:00Z', windows: win, slot: 0, params: [], champion: {}, tested: [], adopted: [], seconds: 1 },
    ] as unknown as Parameters<typeof buildLearningFile>[0]['tuning']['log'];
    const params = {
      version: 1 as const,
      updatedAt: '2026-12-02T10:00:00Z',
      overrides: {},
      history: [
        { at: '2026-12-02T10:00:00Z', paramId: 'elo.k', from: 20, to: 23, roundId: 'r-ok' },
        { at: '2026-11-01T10:00:00Z', paramId: 'viejo.param', from: 1, to: 2, roundId: 'r-viejo' },
        { at: 'ayer', paramId: 'elo.k', from: 20, to: 23, roundId: 'r-x' },
        { at: '2026-11-01T10:00:00Z', paramId: 'Elo K', from: 20, to: 23, roundId: 'r-x' },
      ],
    };
    const f = buildLearningFile({ now: NOW, generatedAt: NOW.toISOString(), records: [], backtest: [], tuning: { params, log }, active: { 'elo.k': 23 }, builds: [] });
    expect(f.tuning.rounds.map((r) => r.id)).toEqual(['r-ok']);
    expect(f.tuning.rounds[0].tested.map((t) => [t.paramId, t.label === t.paramId, t.decision])).toEqual([
      ['elo.k', false, 'adoptado'],
      ['viejo.param', true, 'rechazado'],
    ]);
    expect(f.tuning.history.map((h) => [h.paramId, h.label])).toEqual([
      ['elo.k', TUNABLE_PARAMS.find((p) => p.id === 'elo.k')!.label],
      ['viejo.param', 'viejo.param'],
    ]);
    expect(validateLearningFile(f)).toEqual([]);
  });

  it('una liquidación posterior a «ahora» (build con --now en el pasado) cuenta como pendiente', () => {
    const r = rec('1', '2026-12-03T09:00:00Z', [0.5, 0.3, 0.2], [1, 0]);
    const late = { ...r, result: { ...r.result!, at: '2026-12-03T13:00:00Z' } };
    const f = buildLearningFile({ now: NOW, generatedAt: NOW.toISOString(), records: [late], backtest: [], tuning: { params: null, log: [] }, active: {}, builds: [] });
    expect(f.live).toMatchObject({ records: 1, settled: 0, pending: 1 });
    const g = buildLearningFile({ now: new Date('2026-12-03T13:00:00Z'), generatedAt: NOW.toISOString(), records: [late], backtest: [], tuning: { params: null, log: [] }, active: {}, builds: [] });
    expect(g.live).toMatchObject({ settled: 1, pending: 0 });
  });

  it('en vivo y reconstruido nunca se mezclan', () => {
    const f = buildLearningFile({
      now: NOW,
      generatedAt: NOW.toISOString(),
      records: [rec('1', '2026-11-30T18:00:00Z', [0.5, 0.3, 0.2], [1, 0])],
      backtest: [{ t: Date.parse('2026-11-30T18:00:00Z'), p: { home: 0.2, draw: 0.3, away: 0.5 }, outcome: 0, hg: 1, ag: 0 }],
      tuning: { params: null, log: [] },
      active: {},
      builds: [],
    });
    expect(f.live.totals).toMatchObject({ n: 1, accuracy: 1 });
    expect(f.backtest.totals).toMatchObject({ n: 1, accuracy: 0 });
    expect(f.live.weeks).toHaveLength(1);
    expect(f.backtest.weeks).toHaveLength(1);
    expect(f.live.weeks[0].rps).not.toBe(f.backtest.weeks[0].rps);
    expect(validateLearningFile(f)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Integración: dos builds reales (ahora y +3 h)
// ---------------------------------------------------------------------------

describe('build real sobre el mundo sintético', () => {
  const BUILD_NOW = new Date('2025-11-22T12:00:00Z');
  let tmp: string;

  function stores(finishedSoon: boolean) {
    const world = syntheticWorld(11);
    const out = world.stores.map((s) => ({ ...s, matches: s.matches.filter((m) => Date.parse(m.date) <= BUILD_NOW.getTime() - H) }));
    for (const s of out) for (const m of s.matches) m.season = 2025;
    const A = TEAMS_A.map((t) => t.ref);
    const B = TEAMS_B.map((t) => t.ref);
    const iso = (ms: number) => new Date(BUILD_NOW.getTime() + ms).toISOString();
    const soon = scheduled('liga-a', iso(2 * H), A[0], A[1], { id: 'soon-a01', odds: { provider: 'T', home: 1.9, draw: 3.5, away: 4.2 } });
    const la = out.find((s) => s.compId === 'liga-a')!;
    la.matches.push(finishedSoon ? { ...soon, status: 'finished', statusDetail: 'Final', score: { home: 1, away: 1 }, stats: { home: { goals: 1, corners: 5, yellow: 1 }, away: { goals: 1, corners: 4, yellow: 2 } } } : soon);
    la.matches.push(scheduled('liga-a', iso(DAY), A[2], A[3], { id: 'day-a23' }));
    la.matches.push(scheduled('liga-a', iso(10 * DAY), A[4], A[5], { id: 'far-a45' }));
    out.find((s) => s.compId === 'liga-b')!.matches.push(scheduled('liga-b', iso(3 * DAY), B[0], B[1], { id: 'b-01' }));
    for (const s of out) s.matches.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
    return out;
  }

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'futstat-ledger-build-'));
  });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('el registro crece, congela el partido empezado y lo liquida; learning.json pasa la validación', () => {
    const ledgerDir = path.join(tmp, 'ledger');
    const outDir = path.join(tmp, 'data');
    // fechas de 2025: registro aparte (como --ledger-dir), así que admite la fecha lejos del reloj del sistema
    const opts = { configs: SYN_CONFIGS, outDir, fast: true, log: () => {}, validate: { sanity: false } as const, learning: { ledgerDir, writeLedger: true, allowClockSkew: true } };
    const r1 = runBuild({ ...opts, stores: stores(false), now: BUILD_NOW });
    expect(r1.ledger).toMatchObject({ created: 3, updated: 0, frozen: 0 });
    const l1 = loadLedger(ledgerDir);
    expect([...l1.records.keys()].sort()).toEqual(['b-01', 'day-a23', 'soon-a01']);
    const soon1 = structuredClone(l1.records.get('soon-a01')!);

    const later = new Date(BUILD_NOW.getTime() + 3 * H);
    const r2 = runBuild({ ...opts, stores: stores(true), now: later });
    expect(r2.ledger).toMatchObject({ created: 0, updated: 2, settled: 1 });
    const l2 = loadLedger(ledgerDir);
    const soon2 = l2.records.get('soon-a01')!;
    const { result, ...rest } = soon2;
    expect(rest).toEqual(soon1); // congelado: idéntico salvo la liquidación
    expect(result).toEqual({ at: later.toISOString(), hg: 1, ag: 1, corners: 9, cards: 3 });
    expect(l2.records.get('day-a23')).toMatchObject({ updates: 2, firstRecordedAt: BUILD_NOW.toISOString(), recordedAt: later.toISOString() });
    expect(l2.builds).toHaveLength(2);

    const learning = JSON.parse(fs.readFileSync(path.join(outDir, 'learning.json'), 'utf8')) as LearningFile;
    expect(learning.live).toMatchObject({ records: 3, settled: 1, pending: 2, voided: 0 });
    expect(learning.updates.recentBuilds).toEqual([later.toISOString(), BUILD_NOW.toISOString()]);
    // el registro de builds empezó con el primer build: la página no puede hablar de «los últimos 7 días»
    expect(learning.updates.recordedSince).toBe(BUILD_NOW.toISOString());
    const home = JSON.parse(fs.readFileSync(path.join(outDir, 'home.json'), 'utf8'));
    expect(home.learning).toMatchObject({ settled: 1 });
    expect(validateLearningFile(learning)).toEqual([]);

    // sin permiso para el desfase (registro de producción), la misma fecha lejos del reloj solo lee
    const before = fs.readdirSync(ledgerDir).map((f) => [f, fs.readFileSync(path.join(ledgerDir, f), 'utf8')]);
    const r3 = runBuild({ ...opts, learning: { ledgerDir, writeLedger: true }, stores: stores(true), now: new Date(later.getTime() + H) });
    expect(r3.ledger?.readOnly).toMatch(/lejos del reloj del sistema/);
    expect(fs.readdirSync(ledgerDir).map((f) => [f, fs.readFileSync(path.join(ledgerDir, f), 'utf8')])).toEqual(before);
  });
});

// ---------------------------------------------------------------------------
// Adversarial: build en el inicio + 1 min con OTRO modelo y un almacén atrasado
// ---------------------------------------------------------------------------

describe('congelación frente a un build posterior al inicio con el modelo cambiado', () => {
  const T0 = new Date('2025-11-22T12:00:00Z');
  const KICK = new Date(T0.getTime() + 2 * H);
  let tmp: string;
  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'futstat-ledger-adv-'));
  });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  /** Mundo sintético hasta T0 − 1 h + partidos programados; `extra` añade partidos. */
  function world(extra: (A: MatchRecord['home'][], B: MatchRecord['home'][]) => MatchRecord[]) {
    const w = syntheticWorld(11);
    const out = w.stores.map((s) => ({ ...s, matches: s.matches.filter((m) => Date.parse(m.date) <= T0.getTime() - H) }));
    for (const s of out) for (const m of s.matches) m.season = 2025;
    const A = TEAMS_A.map((t) => t.ref);
    const B = TEAMS_B.map((t) => t.ref);
    const la = out.find((s) => s.compId === 'liga-a')!;
    la.matches.push(...extra(A, B));
    for (const s of out) s.matches.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
    return out;
  }

  it('el registro congelado es idéntico byte a byte y nada se crea después del inicio', async () => {
    const { withOverrides } = await import('../../pipeline/learning/overrides');
    const ledgerDir = path.join(tmp, 'ledger');
    const opts = { configs: SYN_CONFIGS, outDir: path.join(tmp, 'data'), fast: true, log: () => {}, validate: { sanity: false } as const, learning: { ledgerDir, writeLedger: true, allowClockSkew: true } };
    const iso = (d: Date) => d.toISOString();
    // build 1 (T0): «k» empieza a T0 + 2 h; «moved» a T0 + 5 h
    runBuild({
      ...opts,
      now: T0,
      stores: world((A) => [
        scheduled('liga-a', iso(KICK), A[0], A[1], { id: 'k', odds: { provider: 'T', home: 1.9, draw: 3.5, away: 4.2 } }),
        scheduled('liga-a', iso(new Date(T0.getTime() + 5 * H)), A[2], A[3], { id: 'moved' }),
      ]),
    });
    const before = fs.readFileSync(path.join(ledgerDir, '2025-11.json'), 'utf8');
    const recK = JSON.parse(before).records.k as LedgerRecord;
    const recMoved = JSON.parse(before).records.moved as LedgerRecord;
    expect(recK.recordedAt).toBe(T0.toISOString());

    // build 2 (inicio + 1 min) con OTRO modelo (parámetros cambiados) y un almacén atrasado: «k» sigue «scheduled»,
    // «moved» se adelantó a antes de ahora (sigue «scheduled») y aparece «late» (empezó hace 1 min, sigue «scheduled»)
    const now2 = new Date(KICK.getTime() + 60_000);
    const r2 = withOverrides({ 'elo.k': 35, 'elo.homeAdv': 85, 'stats.priorN': 15 }, () =>
      runBuild({
        ...opts,
        now: now2,
        stores: world((A) => [
          scheduled('liga-a', iso(KICK), A[0], A[1], { id: 'k', odds: { provider: 'T', home: 5, draw: 5, away: 1.2 } }),
          scheduled('liga-a', iso(new Date(T0.getTime() + H)), A[2], A[3], { id: 'moved' }),
          scheduled('liga-a', iso(KICK), A[4], A[5], { id: 'late' }),
        ]),
      }),
    );
    expect(r2.ledger).toMatchObject({ created: 0, updated: 0 });
    const after = JSON.parse(fs.readFileSync(path.join(ledgerDir, '2025-11.json'), 'utf8')).records as Record<string, LedgerRecord>;
    expect(after.k).toEqual(recK); // congelado: ni la predicción, ni las cuotas, ni la versión cambian
    expect(after.moved).toEqual(recMoved); // adelantado a antes de ahora: no se actualiza
    expect(after.late).toBeUndefined(); // visto por primera vez después del inicio: nunca se crea
    for (const r of Object.values(after)) expect(Date.parse(r.recordedAt)).toBeLessThan(Math.min(Date.parse(r.kickoff), now2.getTime()));
  });
});
