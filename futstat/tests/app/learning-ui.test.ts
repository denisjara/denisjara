/**
 * Página «Aprendizaje»: utilidades puras de src/app/lib/learning.ts (frase de estado, evidencia en español llano de cada
 * prueba campeón/aspirante, resumen de ronda, agregados semanales, días de calendario y ritmo de publicación).
 *
 * Todo el archivo corre en America/Bogota (UTC−5): los días de calendario («YYYY-MM-DD», lunes de semana ISO) deben
 * mostrarse como el MISMO día en cualquier zona horaria, nunca como el día anterior al oeste de UTC.
 */
const PREV_TZ = process.env.TZ;
process.env.TZ = 'America/Bogota';

import { afterAll, describe, expect, it } from 'vitest';
import type { LearningChallenger, LearningFile, LearningRound, LearningWeek } from '../../src/types/data';
import { normalizeDataFile } from '../../src/app/lib/sanitize';
import { shortDate } from '../../src/app/lib/format';
import {
  MIN_WEEK_N,
  CADENCE_LABEL_CHAR_PX,
  CADENCE_LABEL_GAP_PX,
  VOIDED_NOTE,
  cadence,
  cadenceAxis,
  cadenceDayLabels,
  challengerEvidence,
  dayKeyTime,
  dayText,
  groupByParam,
  isFaintWeek,
  lastWeeksText,
  learningHeadline,
  liveCountsText,
  liveWaitingText,
  milli,
  paramLabel,
  poolWeeks,
  roundSummary,
  storedHint,
  targetPlain,
  trendPhrase,
  weekNote,
  weeksSpanText,
  windowWeeks,
  worsePlain,
} from '../../src/app/lib/learning';
import { roundSummaryText } from '../../pipeline/learning/publish';
import { MOCK_REMOVED_PARAM, mockLearningFile } from '../../scripts/mock-learning';

afterAll(() => {
  if (PREV_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = PREV_TZ;
});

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

/** dos números seguidos sin palabra en medio («… 2,5 0,41 milésimas»): nunca en un texto de evidencia */
const TWO_NUMBERS = /\d\s+[−+-]?\d/;

describe('días de calendario (zona horaria al oeste de UTC)', () => {
  it('la zona del test está activa: un día leído como medianoche UTC sale el día anterior', () => {
    expect(new Date(2026, 10, 30).getTimezoneOffset()).toBe(300);
    expect(shortDate('2026-11-30')).toBe('dom 29 nov');
  });

  it('dayText muestra el mismo día de calendario; dayKeyTime es la medianoche local', () => {
    expect(dayText('2026-11-30')).toBe('lun 30 nov');
    expect(dayText('2026-12-01')).toBe('mar 1 dic');
    expect(dayText('2026-06-08')).toBe('lun 8 jun');
    expect(dayText(undefined)).toBe('—');
    expect(dayText('2026-11-30T00:00:00Z')).toBe('—');
    const t = dayKeyTime('2026-11-30');
    expect(new Date(t).getDate()).toBe(30);
    expect(new Date(t).getHours()).toBe(0);
    expect(new Date(t).getDay()).toBe(1);
    expect(Number.isNaN(dayKeyTime('x'))).toBe(true);
  });

  it('el backtest dice qué semanas cubre, nunca «la temporada»', () => {
    const ws = [week('2026-11-30', 68, 0.5, 0.2), week('2026-06-08', 8, 0.4, 0.21), week('2026-06-15', 120, 0.5, 0.2)];
    expect(weeksSpanText(ws)).toBe('Últimas 3 semanas (desde el lun 8 jun)');
    expect(weeksSpanText([ws[0]])).toBe('Última semana (desde el lun 30 nov)');
    expect(weeksSpanText([])).toBe('');
  });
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

  it('semanas poco fiables: en curso o con menos de 30 partidos', () => {
    expect(MIN_WEEK_N).toBe(30);
    expect(isFaintWeek({ n: 29 })).toBe(true);
    expect(isFaintWeek({ n: 30 })).toBe(false);
    expect(isFaintWeek({ n: 200, partial: true })).toBe(true);
    expect(weekNote({ n: 200, partial: true })).toBe('en curso');
    expect(weekNote({ n: 8 })).toBe('pocos partidos');
    expect(weekNote({ n: 80 })).toBeUndefined();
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

  it('las anuladas nunca cuentan como pendientes', () => {
    const f = norm(mockLearningFile(NOW, { empty: true }));
    f.live = { ...f.live, records: 12, settled: 0, pending: 9, voided: 3 };
    const s = learningHeadline(f).sentence;
    expect(s).toMatch(/9 predicciones guardadas antes del partido esperan su resultado \(3 anuladas, que no cuentan\)/);
    expect(s).not.toMatch(/12 predicciones/);
    f.live = { ...f.live, records: 1, pending: 1, voided: 0 };
    expect(learningHeadline(f).sentence).toMatch(/1 predicción guardada antes del partido espera su resultado\./);
    expect(liveCountsText({ settled: 12, pending: 30, voided: 2 })).toBe('12 liquidadas · 30 pendientes · 2 anuladas');
    expect(liveCountsText({ settled: 1, pending: 1, voided: 0 })).toBe('1 liquidada · 1 pendiente');
  });

  it('con registro en vivo da acierto, mercado en los mismos partidos, Brier y la tendencia (y marca la semana en curso)', () => {
    const f = norm(mockLearningFile(NOW));
    const h = learningHeadline(f);
    expect(h.hasLive).toBe(true);
    // el mock empieza en un jueves: la semana actual está en curso; el primer lunes se muestra como lunes en Bogotá
    expect(f.live.weeks[0].partial).toBe(true);
    expect(h.sentence).toMatch(/^Últimas 4 semanas \(desde el lun \d+ [a-z]+, [\d.]+ partidos, la actual en curso\): /);
    expect(h.sentence).toMatch(/acierto 1X2 \d+,\d%/);
    expect(h.sentence).toMatch(/modelo \d+,\d%, mercado \d+,\d%/);
    expect(h.sentence).toMatch(/Brier 0,\d{3}/);
    // la tendencia del mock no tiene datos suficientes: no se inventa un veredicto
    expect(f.live.trend[0].verdict).toBe('sin datos');
    expect(h.sentence).toMatch(/aún no hay partidos suficientes para comparar los últimos 28 días con los 28 anteriores/);
  });

  it('«Guardadas»: «aún sin registros» solo con 0 registros; sin fecha de inicio válida, sin fecha', () => {
    expect(storedHint({ records: 0, since: undefined })).toBe('aún sin registros');
    // el sanitizador descarta un since inválido sin tocar records: nunca «4 · aún sin registros»
    expect(storedHint({ records: 4, since: undefined })).toBe('antes del partido');
    expect(storedHint({ records: 4, since: '2026-12-01T12:00:00Z' })).toBe(`antes del partido, desde el ${shortDate('2026-12-01T12:00:00Z')}`);
  });

  it('registro sin liquidar: con 0 pendientes no dice «Hay 0 predicciones…»; cuenta y explica las anuladas', () => {
    const since = '2026-12-01T12:00:00Z';
    const onlyVoided = liveWaitingText({ pending: 0, voided: 3, since });
    expect(onlyVoided).toMatch(/^Ninguna predicción guardada espera su resultado: 3 anuladas, que no cuentan \(el registro empezó el /);
    expect(onlyVoided).not.toMatch(/Hay 0|esperando su resultado/);
    expect(onlyVoided.endsWith(VOIDED_NOTE)).toBe(true);
    expect(liveWaitingText({ pending: 0, voided: 1, since: undefined })).toMatch(/^Ninguna predicción guardada espera su resultado: 1 anulada, que no cuenta\. /);
    const waiting = liveWaitingText({ pending: 30, voided: 0, since });
    expect(waiting).toMatch(/^Hay 30 predicciones guardadas antes del partido esperando su resultado \(el registro empezó el /);
    expect(waiting).not.toMatch(/Anuladas/);
    expect(liveWaitingText({ pending: 1, voided: 2, since })).toMatch(/^Hay 1 predicción guardada .*Anuladas: /);
  });

  it('una sola semana: «Última semana», en singular', () => {
    const f = norm(mockLearningFile(NOW));
    f.live.weeks = [{ ...f.live.weeks[0], from: '2026-11-30', to: '2026-12-06', partial: true }];
    const h = learningHeadline(f);
    expect(h.sentence).toMatch(/^Última semana \(desde el lun 30 nov, [\d.]+ partidos, en curso\): /);
    // la tendencia sin datos nombra su propia ventana (28 días móviles), no «compararlas con las 4 anteriores», que con una
    // sola semana no tenía antecedente y no era la ventana que mide
    expect(h.sentence).toMatch(/aún no hay partidos suficientes para comparar los últimos 28 días con los 28 anteriores\.$/);
    expect(h.sentence).not.toMatch(/compararlas|las 4 anteriores/);
    expect(trendPhrase(undefined)).toBe('aún no hay partidos suficientes para comparar los últimos 28 días con los 28 anteriores');
    expect(lastWeeksText(1)).toBe('Última semana');
    expect(lastWeeksText(4)).toBe('Últimas 4 semanas');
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
      'Bajó 0,38 milésimas el error de córners y tarjetas en 8 semanas con 1.467 partidos (intervalo del 95 % entre −0,52 y −0,26) y en la última semana también bajó (0,77 milésimas con 225 partidos). Sin efectos negativos significativos: se adopta.',
    );
  });

  it('«peor» solo si el intervalo queda entero por encima de 0; si incluye el 0, «sin diferencia clara»', () => {
    const worse = challengerEvidence(ch({ decision: 'rechazado', select: { n: 1500, delta: 0.00052, ciLow: 0.00039, ciHigh: 0.00065 } }), round);
    expect(worse.kind).toBe('empeora');
    expect(worse.text).toMatch(/^Subió 0,52 milésimas el error de .*: peor que el actual, se descarta\.$/);
    // r-2026-12-03, elo.k 20 → 18: Δ +0,05 con intervalo [−0,02; +0,13]
    const up = challengerEvidence(ch({ decision: 'rechazado', select: { n: 1513, delta: 0.00005, ciLow: -0.00002, ciHigh: 0.00013 } }), round);
    expect(up.kind).toBe('ruido');
    expect(up.text).toMatch(/^Subió 0,05 milésimas .*\(intervalo del 95 % entre −0,02 y \+0,13\): sin diferencia clara \(el intervalo incluye el 0, así que puede ser azar\)\. No se cambia\.$/);
    expect(up.text).not.toMatch(/[Pp]eor/);
    const down = challengerEvidence(ch({ decision: 'rechazado', select: { n: 1500, delta: -0.00006, ciLow: -0.00018, ciHigh: 0.00003 } }), round);
    expect(down.kind).toBe('ruido');
    expect(down.text).toMatch(/^Bajó 0,06 milésimas .*sin diferencia clara/);
    // sin intervalo publicado no se afirma ni «incluye el 0» ni «peor»
    const noCi = challengerEvidence(ch({ decision: 'rechazado', select: { n: 1500, delta: 0.0001 } }), round);
    expect(noCi.text).not.toMatch(/incluye el 0|[Pp]eor/);
  });

  it('rechazado por la ventana fresca o por un efecto lateral, en el orden de la regla', () => {
    const fresh = challengerEvidence(ch({ decision: 'rechazado', fresh: { n: 200, delta: 0.0002 } }), round);
    expect(fresh.kind).toBe('no-confirma');
    expect(fresh.text).toMatch(/pero no se confirmó en la última semana: allí subió 0,20 milésimas con 200 partidos\. No se cambia\.$/);
    const side = challengerEvidence(ch({ decision: 'rechazado', worse: ['>= 1 tiro a puerta Brier (selección)', '>= 1 tiro a puerta Brier (fresca)'] }), round);
    expect(side.kind).toBe('efecto-lateral');
    expect(side.text).toMatch(/empeoró de forma significativa el error de jugador con 1\+ tiro a puerta en las semanas de selección; jugador con 1\+ tiro a puerta en la última semana\. No se cambia\.$/);
  });

  it('rechazado por la corrección de comparaciones múltiples (enmienda 1): se dice antes que la ventana fresca', () => {
    // motivo tal como lo escribe autotune.ts → decide()
    const reason =
      'selección: Δ -0.00030 con IC 95 % [-0.00050; -0.00001], pero con la corrección por probar varios aspirantes a la vez el límite alto es 0.00002 (no queda por debajo de 0): la mejora puede ser suerte';
    const e = challengerEvidence(
      ch({ decision: 'rechazado', select: { n: 900, delta: -0.0003, ciLow: -0.0005, ciHigh: -0.00001 }, fresh: { n: 150, delta: 0.0003 }, reason }),
      round,
    );
    expect(e.kind).toBe('comparaciones');
    expect(e.text).toBe(
      'Bajó 0,30 milésimas el error de córners y tarjetas en 8 semanas con 900 partidos (intervalo del 95 % entre −0,50 y −0,01), pero al corregir por probar varios aspirantes a la vez el límite alto pasa a +0,02 milésimas y no queda por debajo de 0: la mejora puede ser azar. No se cambia.',
    );
    expect(e.text).not.toMatch(/Δ|IC/);
  });

  it('pasó la regla pero otro aspirante mejoró más (un cambio por ronda): lo dice sin «No se cambia»', () => {
    const winner = ch({ to: 32, toText: '32', select: { n: 1467, delta: -0.0004, ciLow: -0.0006, ciHigh: -0.0002 } });
    const loser = ch({
      to: 50,
      toText: '50',
      decision: 'rechazado',
      select: { n: 1467, delta: -0.0003, ciLow: -0.0005, ciHigh: -0.0001 },
      reason: 'también pasa la regla, pero el otro vecino (32) mejora más en la selección (Δ -0.00040 frente a -0.00030)',
    });
    const same = challengerEvidence(loser, { ...round, tested: [winner, loser] });
    expect(same.kind).toBe('superado');
    expect(same.text).toMatch(/: también cumplía la regla, pero el otro valor vecino \(32\) mejoró más \(−0,40 frente a −0,30 milésimas\) y solo se adopta uno de los dos valores vecinos\. Este no se adopta\.$/);
    expect(same.text).not.toMatch(/No se cambia/);

    const other = ch({ paramId: 'elo.k', label: 'Elo: factor K', from: 20, to: 0.5, fromText: '20', toText: '0.5', select: { n: 1500, delta: -0.0005, ciLow: -0.0007, ciHigh: -0.0003 } });
    const lost = challengerEvidence({ ...loser, reason: 'también pasa la regla, pero como mucho se adopta un cambio por ronda (enmienda 2) y elo.k 20 → 0.5 mejora más' }, { ...round, tested: [other, loser] });
    expect(lost.kind).toBe('superado');
    expect(lost.text).toMatch(/pero «Elo: factor K» \(20 → 0,5\) mejoró más \(−0,50 frente a −0,30 milésimas\) y como mucho se adopta un cambio por ronda\. Este no se adopta\.$/);
    // los miles siguen con punto: solo los valores del pipeline pasan por localizeDecimals
    expect(lost.text).toMatch(/con 1\.467 partidos/);

    // sin la ronda completa, el motivo del pipeline basta para clasificarlo
    expect(challengerEvidence(loser, round)).toMatchObject({ kind: 'superado', text: expect.stringMatching(/otro aspirante de la ronda mejoró más/) });
  });

  it('motivo desconocido: frase completa, con el motivo entre paréntesis y punto final', () => {
    const e = challengerEvidence(ch({ decision: 'rechazado', reason: 'motivo nuevo del pipeline.' }), round);
    expect(e.kind).toBe('ruido');
    expect(e.text).toMatch(/, pero no cumplió la regla \(motivo nuevo del pipeline\)\. No se cambia\.$/);
  });

  it('nunca dos números seguidos, también con objetivos que acaban en cifra (más/menos 2,5)', () => {
    const target = '1X2 RPS + Más/menos 2,5 Brier'; // targetText de dc.xi
    expect(targetPlain(target)).toBe('1X2 y goles más/menos 2,5');
    const cases: Partial<LearningChallenger>[] = [
      {},
      { decision: 'rechazado', select: { n: 1513, delta: 0.00008, ciLow: 0.00001, ciHigh: 0.00015 } },
      { decision: 'rechazado', select: { n: 1513, delta: -0.00006, ciLow: -0.00018, ciHigh: 0.00003 } },
      { decision: 'rechazado', fresh: { n: 96, delta: 0.00008 } },
      { decision: 'rechazado', worse: ['Goleador Brier (selección)'] },
      { decision: 'sin datos', select: { n: 2 }, fresh: { n: 0 } },
    ];
    for (const c of cases) {
      const e = challengerEvidence(ch({ target, ...c }), round);
      expect(e.text, e.text).not.toMatch(TWO_NUMBERS);
    }
  });

  it('sin datos: dice cuántos partidos había', () => {
    const e = challengerEvidence(ch({ decision: 'sin datos', target: 'cards + teamCards', select: { n: 2 }, fresh: { n: 0 } }), round);
    expect(e.kind).toBe('sin-datos');
    expect(e.text).toBe('No había partidos suficientes con datos de tarjetas y tarjetas por equipo para decidir: 2 en la selección y 0 en la última semana. No se cambia nada hasta que los haya.');
  });

  it('objetivos y métricas legibles', () => {
    expect(targetPlain('rps + ouBrier')).toBe('1X2 y goles más/menos 2,5');
    expect(targetPlain('Córners Brier + Tarjetas Brier + Faltas Brier + Tiros Brier + Tiros a puerta Brier')).toBe('córners, tarjetas, faltas, tiros y tiros a puerta');
    expect(targetPlain('1X2 RPS')).toBe('1X2');
    expect(targetPlain('Más/menos 2,5 Brier + Goles equipo Brier (0,5/1,5)')).toBe('goles más/menos 2,5 y goles por equipo');
    expect(worsePlain(['Goleador Brier (selección)', 'Goleador log-loss (selección)', 'Más/menos 2.5 Brier (fresca)'])).toBe(
      'goleador en las semanas de selección; goles más/menos 2,5 en la última semana',
    );
    expect(targetPlain('Tarjetas Brier + Tarjetas equipo Brier · segmento Árbitro >= 5 previos')).toBe('tarjetas y tarjetas por equipo (solo partidos con un árbitro de 5 o más partidos previos)');
    expect(milli(-0.00041)).toBe('−0,41');
    expect(milli(0.00005)).toBe('+0,05');
    expect(milli(0.000004)).toBe('+0,004');
    expect(windowWeeks(round.windows.select.from, round.windows.select.to)).toBe(8);
  });
});

describe('resumen de ronda (la misma redacción que la portada)', () => {
  const rej = (over: Partial<LearningChallenger>) => ch({ decision: 'rechazado', ...over });
  const sinDatos = ch({ decision: 'sin datos', select: { n: 2 }, fresh: { n: 0 } });
  const improvedVetoed = rej({ worse: ['Goleador Brier (selección)'] });
  const noise = rej({ select: { n: 1500, delta: -0.00006, ciLow: -0.00018, ciHigh: 0.00003 } });

  it('las cuatro redacciones del contrato, con singular y plural', () => {
    expect(roundSummary({ tested: [ch({}), noise] })).toBe('Adoptado: Estadísticas: contracción 40 → 32.');
    expect(roundSummary({ tested: [improvedVetoed, noise, sinDatos, noise, noise, sinDatos] })).toBe(
      '1 de 6 pruebas mejoró su objetivo pero no superó las demás comprobaciones; no se cambia nada.',
    );
    expect(roundSummary({ tested: [improvedVetoed, improvedVetoed, noise] })).toBe('2 de 3 pruebas mejoraron su objetivo pero no superaron las demás comprobaciones; no se cambia nada.');
    expect(roundSummary({ tested: [sinDatos, sinDatos] })).toBe('Sin datos suficientes en las 2 pruebas; no se cambia nada.');
    expect(roundSummary({ tested: [sinDatos] })).toBe('Sin datos suficientes en la única prueba; no se cambia nada.');
    expect(roundSummary({ tested: [noise, sinDatos, noise] })).toBe('3 pruebas, ninguna mejora significativa; no se cambia nada.');
    expect(roundSummary({ tested: [noise] })).toBe('1 prueba, ninguna mejora significativa; no se cambia nada.');
    // un parámetro que ya no está en el registro: su etiqueta es el id
    expect(roundSummary({ tested: [ch({ paramId: 'props.minutesN', label: '', fromText: '6', toText: '9' })] })).toBe('Adoptado: props.minutesN 6 → 9.');
  });

  it('coincide palabra por palabra con el resumen del pipeline (home.json → lastRound.text)', () => {
    const sets: LearningChallenger[][] = [
      [ch({}), noise],
      [improvedVetoed, noise, sinDatos],
      [improvedVetoed, improvedVetoed, noise],
      [sinDatos, sinDatos],
      [sinDatos],
      [noise, sinDatos],
      [noise],
    ];
    for (const tested of sets) expect(roundSummary({ tested })).toBe(roundSummaryText(tested));
    const f = norm(mockLearningFile(NOW));
    expect(f.tuning.rounds.length).toBeGreaterThanOrEqual(3);
    for (const r of f.tuning.rounds) expect(roundSummary(r)).toBe(roundSummaryText(r.tested));
  });

  it('rondas del mock: adopción, mejora vetada y parámetro retirado (etiqueta = id)', () => {
    const f = norm(mockLearningFile(NOW));
    const withAdoption = f.tuning.rounds.find((r) => r.id === 'r-mock-2')!;
    expect(roundSummary(withAdoption)).toMatch(/^Adoptado: .+ → .+\.$/);
    const vetoed = f.tuning.rounds.find((r) => r.id === 'r-mock-1')!;
    expect(roundSummary(vetoed)).toMatch(/^1 de \d+ pruebas mejoró su objetivo pero no superó las demás comprobaciones; no se cambia nada\.$/);
    expect(roundSummary(vetoed)).not.toMatch(/ninguna mejora/);
    const removed = f.tuning.rounds.find((r) => r.id === 'r-mock-0')!;
    expect(roundSummary(removed)).toMatch(new RegExp(`^Adoptado: ${MOCK_REMOVED_PARAM.replace('.', '\\.')} `));
    const g = groupByParam(removed.tested);
    expect(g.find((x) => x.paramId === MOCK_REMOVED_PARAM)!.label).toBe(MOCK_REMOVED_PARAM);
    expect(g.flatMap((x) => x.items)).toHaveLength(removed.tested.length);
    expect(paramLabel(f.tuning.params, MOCK_REMOVED_PARAM)).toBe(MOCK_REMOVED_PARAM);
    // cada aspirante de las rondas del mock tiene una evidencia sin números pegados
    for (const r of f.tuning.rounds) for (const t of r.tested) expect(challengerEvidence(t, r).text).not.toMatch(TWO_NUMBERS);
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

  it('el eje acaba en «ahora» y dura al menos 24 h, también con una sola publicación reciente', () => {
    const now = Date.parse('2026-12-03T16:10:00Z');
    const one = cadence(['2026-12-03T15:34:31Z'], now);
    const a = cadenceAxis(one.builds, now);
    expect(a.end).toBe(now);
    expect(a.end - a.start).toBe(24 * 3_600_000);
    // la publicación queda cerca del borde derecho, no en medio del eje
    expect((one.builds[0] - a.start) / (a.end - a.start)).toBeGreaterThan(0.95);
    // con 7+ días de publicaciones, el eje se recorta a 7 días
    const many = cadence(['2026-11-20T10:00:00Z', '2026-12-03T15:00:00Z'], now);
    const b = cadenceAxis(many.builds, now);
    expect(b.end - b.start).toBe(7 * 86_400_000);
    // sin publicaciones: las últimas 24 h
    expect(cadenceAxis([], now)).toEqual({ start: now - 86_400_000, end: now });
  });

  it('etiquetas de día: a 360 px se aclaran (siempre la más reciente), nunca se pisan ni se salen por la derecha', () => {
    // 42 publicaciones cada 4 h durante 7 días (el latido parado y las tareas de respaldo)
    const now = Date.parse('2026-12-03T16:10:00Z');
    const builds = Array.from({ length: 42 }, (_, i) => new Date(now - 5 * 60_000 - i * 4 * 3_600_000).toISOString());
    const c = cadence(builds, now);
    const { start, end } = cadenceAxis(c.builds, now);
    const days: number[] = [];
    const d = new Date(start);
    d.setHours(24, 0, 0, 0);
    for (; d.getTime() < end; d.setDate(d.getDate() + 1)) days.push(d.getTime());
    expect(days.length).toBeGreaterThanOrEqual(6);
    const check = (W: number, nowAt?: number) => {
      const m = { l: 6, r: 6 };
      const e = nowAt ?? end;
      const sx = (t: number) => m.l + ((t - start) / (e - start)) * (W - m.l - m.r);
      const labels = cadenceDayLabels(days, sx, W - m.r, (t) => shortDate(t));
      const w = (s: string) => s.length * CADENCE_LABEL_CHAR_PX;
      for (let i = 1; i < labels.length; i++) expect(labels[i - 1].x + w(labels[i - 1].text) + CADENCE_LABEL_GAP_PX).toBeLessThanOrEqual(labels[i].x);
      const last = labels[labels.length - 1];
      expect(last.t).toBe(days[days.length - 1]);
      expect(last.x + w(last.text)).toBeLessThanOrEqual(W - m.r + 1e-9);
      expect(labels[0].x).toBeGreaterThanOrEqual(m.l);
      return labels;
    };
    // 360 px de pantalla: el SVG mide unos 294 px → uno de cada dos días
    const narrow = check(294);
    expect(narrow.length).toBeLessThan(days.length);
    expect(narrow.length).toBeGreaterThanOrEqual(Math.floor(days.length / 2));
    // con anchura de sobra, todos los días
    expect(check(900)).toHaveLength(days.length);
    // justo después de medianoche: la etiqueta del último día se recorta hacia dentro y no se sale
    const justAfter = days[days.length - 1] + 10 * 60_000;
    check(294, justAfter);
    check(600, justAfter);
    expect(cadenceDayLabels([], (t) => t, 100, String)).toEqual([]);
  });
});
