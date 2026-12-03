/**
 * «Aprendizaje» en la app: normalización defensiva de learning.json y de HomeFile.learning (src/app/lib/sanitize.ts).
 * La app nunca presenta como mejora o adopción algo que no cumple la regla, aunque el archivo lo diga.
 */
import { describe, expect, it } from 'vitest';
import type { HomeFile, LearningChallenger, LearningFile } from '../../src/types/data';
import { normalizeDataFile } from '../../src/app/lib/sanitize';
import { challengerEvidence, weekNote } from '../../src/app/lib/learning';
import { MOCK_REMOVED_PARAM, mockLearningFile } from '../../scripts/mock-learning';
import { homeLearning } from '../../pipeline/learning/publish';

const NOW = new Date('2026-12-03T12:00:00Z');

describe('learning.json en la app', () => {
  it('un archivo válido (completo o vacío) no cambia de contenido al normalizarse', () => {
    for (const f of [mockLearningFile(NOW), mockLearningFile(NOW, { empty: true })]) {
      const raw = JSON.parse(JSON.stringify(f));
      const g = normalizeDataFile('learning.json', raw) as LearningFile;
      expect(JSON.parse(JSON.stringify(g))).toEqual(raw);
    }
  });

  it('veredictos y adopciones sin la evidencia que exige la regla se degradan; la basura no rompe nada', () => {
    const raw = JSON.parse(JSON.stringify(mockLearningFile(NOW))) as LearningFile;
    raw.live.trend[0] = { ...raw.live.trend[0], verdict: 'mejora', diff: 0.01, ciLow: -0.01, ciHigh: 0.02 };
    const adopted = raw.tuning.rounds[0].tested.find((t) => t.decision === 'adoptado')!;
    adopted.select.ciHigh = 0.001;
    (raw.live.weeks as unknown[]).push({ week: 'x', n: 'mucho' }, null, 7);
    (raw.updates.recentBuilds as unknown[]).push('ayer', 3);
    (raw.links as unknown[]).push({ label: 'malo', route: 'javascript:alert(1)' });
    const g = normalizeDataFile('learning.json', raw) as LearningFile;
    expect(g.live.trend[0].verdict).toBe('sin datos');
    expect(g.live.trend[0].diff).toBeUndefined();
    // degradada a «rechazado» (no a «sin datos»): la evidencia dice qué falla, no «no había partidos suficientes»
    expect(g.tuning.rounds[0].tested.find((t) => t.paramId === adopted.paramId && t.to === adopted.to)!.decision).toBe('rechazado');
    expect(g.tuning.rounds[0].adopted).toEqual([]);
    expect(g.live.weeks).toHaveLength(mockLearningFile(NOW).live.weeks.length);
    expect(g.updates.recentBuilds.every((b) => Number.isFinite(Date.parse(b)))).toBe(true);
    expect(g.links.every((l) => l.route.startsWith('/'))).toBe(true);

    const junk = normalizeDataFile('learning.json', { generatedAt: '2026-12-03T12:00:00Z', live: 5, tuning: { rounds: 'x' } }) as LearningFile;
    expect(junk.live).toMatchObject({ kind: 'en-vivo', records: 0, settled: 0, weeks: [], trend: [] });
    expect(junk.backtest.weeks).toEqual([]);
    expect(junk.tuning.rounds).toEqual([]);
    expect(junk.notes).toEqual([]);
  });

  it('contrato: anuladas (0 si faltan), semana en curso y parámetros retirados del registro se conservan', () => {
    const raw = JSON.parse(JSON.stringify(mockLearningFile(NOW))) as LearningFile;
    const g = normalizeDataFile('learning.json', JSON.parse(JSON.stringify(raw))) as LearningFile;
    expect(g.live.voided).toBe(raw.live.voided);
    expect(g.live.voided).toBeGreaterThan(0);
    expect(g.live.weeks[0].partial).toBe(true);
    expect(g.tuning.history.some((h) => h.paramId === MOCK_REMOVED_PARAM && h.label === MOCK_REMOVED_PARAM)).toBe(true);
    expect(g.tuning.rounds.some((r) => r.tested.some((t) => t.paramId === MOCK_REMOVED_PARAM))).toBe(true);

    // un archivo anterior al contrato (sin voided): 0, sin recalcular nada más
    const old = JSON.parse(JSON.stringify(raw));
    delete old.live.voided;
    old.live.records = old.live.settled + old.live.pending;
    const o = normalizeDataFile('learning.json', old) as LearningFile;
    expect(o.live).toMatchObject({ voided: 0, records: raw.live.settled + raw.live.pending, settled: raw.live.settled, pending: raw.live.pending });
    // «partial» solo se acepta como true
    const p = JSON.parse(JSON.stringify(raw));
    p.live.weeks[0].partial = 'sí';
    expect((normalizeDataFile('learning.json', p) as LearningFile).live.weeks[0].partial).toBeUndefined();
  });

  it('«en curso» solo en la semana más reciente y solo si no había terminado en generatedAt (en vivo y backtest)', () => {
    const raw = JSON.parse(JSON.stringify(mockLearningFile(NOW))) as LearningFile;
    for (const w of [...raw.live.weeks, ...raw.backtest.weeks]) w.partial = true;
    const g = normalizeDataFile('learning.json', raw) as LearningFile;
    for (const weeks of [g.live.weeks, g.backtest.weeks]) {
      // la semana del lunes 30-nov sigue en curso el jueves 3-dic; las anteriores ya habían terminado
      expect(weeks[0]).toMatchObject({ from: '2026-11-30', partial: true });
      expect(weeks.slice(1).every((w) => w.partial === undefined)).toBe(true);
    }
    expect(weekNote(g.live.weeks[1])).not.toBe('en curso');

    // la más reciente ya había terminado en generatedAt (publicado el lunes siguiente): tampoco está en curso
    const later = JSON.parse(JSON.stringify(raw)) as LearningFile;
    later.generatedAt = '2026-12-07T00:30:00Z';
    const h = normalizeDataFile('learning.json', later) as LearningFile;
    expect(h.live.weeks.every((w) => w.partial === undefined)).toBe(true);
    expect(h.backtest.weeks.every((w) => w.partial === undefined)).toBe(true);
    // y el archivo honesto (solo la última en curso) no cambia
    const honest = normalizeDataFile('learning.json', JSON.parse(JSON.stringify(mockLearningFile(NOW)))) as LearningFile;
    expect(honest.live.weeks.filter((w) => w.partial)).toHaveLength(1);
    expect(honest.backtest.weeks.filter((w) => w.partial)).toHaveLength(1);
  });

  it('una adopción sin respaldo pasa a «rechazado»: la evidencia explica el fallo, nunca «no había partidos suficientes»', () => {
    const base = JSON.parse(JSON.stringify(mockLearningFile(NOW))) as LearningFile;
    const at = (over: Partial<LearningChallenger>) => {
      const raw = JSON.parse(JSON.stringify(base)) as LearningFile;
      raw.tuning.rounds[0].tested[0] = { ...raw.tuning.rounds[0].tested[0], decision: 'adoptado', reason: 'cumple la regla: se adopta', worse: [], ...over };
      const g = normalizeDataFile('learning.json', raw) as LearningFile;
      const r = g.tuning.rounds[0];
      return { c: r.tested[0], e: challengerEvidence(r.tested[0], r), r };
    };
    // IC alto por encima de 0 con muestras grandes (el caso del hallazgo)
    const ci = at({ select: { n: 1488, delta: -0.0004, ciLow: -0.0008, ciHigh: 0.0001 }, fresh: { n: 230, delta: -0.0002 } });
    expect(ci.c.decision).toBe('rechazado');
    expect(ci.r.adopted).not.toContain(`${ci.c.paramId}: ${ci.c.fromText} → ${ci.c.toText}`);
    expect(ci.e.kind).toBe('ruido');
    expect(ci.e.text).toMatch(/sin diferencia clara/);
    // confirmación que sube
    const fr = at({ select: { n: 1488, delta: -0.0004, ciLow: -0.0008, ciHigh: -0.0001 }, fresh: { n: 230, delta: 0.0003 } });
    expect(fr.c.decision).toBe('rechazado');
    expect(fr.e.kind).toBe('no-confirma');
    // efecto lateral publicado: la regla no adopta con efectos negativos significativos
    const side = at({ select: { n: 1488, delta: -0.0004, ciLow: -0.0008, ciHigh: -0.0001 }, fresh: { n: 230, delta: -0.0002 }, worse: ['Goleador Brier (selección)'] });
    expect(side.c.decision).toBe('rechazado');
    expect(side.e.kind).toBe('efecto-lateral');
    // sin confirmación publicada: no se dice «también cumplía la regla» (la ronda del mock adopta otro aspirante) ni se
    // repite el motivo que hablaba de adoptar
    const none = at({ select: { n: 1488, delta: -0.0004, ciLow: -0.0008, ciHigh: -0.0001 }, fresh: { n: 230 } });
    expect(none.c.decision).toBe('rechazado');
    expect(none.e.text).toMatch(/la evidencia publicada no respalda la adopción/);
    expect(none.r.tested.some((t) => t.decision === 'adoptado')).toBe(true);
    expect(none.e.text).not.toMatch(/cumplía la regla|se adopta/);
    for (const x of [ci, fr, side, none]) {
      expect(x.e.kind).not.toBe('sin-datos');
      expect(x.e.text).not.toMatch(/No había partidos suficientes/);
    }
    // una adopción con evidencia completa se mantiene
    const ok = at({ select: { n: 1488, delta: -0.0004, ciLow: -0.0008, ciHigh: -0.0001 }, fresh: { n: 230, delta: -0.0002 } });
    expect(ok.c.decision).toBe('adoptado');
    expect(ok.c.reason).toBe('cumple la regla: se adopta');
  });

  it('rutas, ids y cifras fuera de rango se descartan', () => {
    const raw = JSON.parse(JSON.stringify(mockLearningFile(NOW))) as LearningFile;
    const links = raw.links.length;
    for (const route of ['//16843009/x', '//0x7f000001/x', '//intranet/x', '/HOY', '/hoy/../x', 'https://x.example/hoy', '/hoy?x=1']) {
      (raw.links as unknown[]).push({ label: 'malo', route, description: 'x' });
    }
    (raw.links as unknown[]).push({ label: 'bueno', route: '/hoy', description: 'Pronósticos del día' });
    (raw.tuning.nextParams as unknown[]).push('x'.repeat(3000), 'no.existe', 7);
    raw.updates.maxGapHours = 1e308;
    const g = normalizeDataFile('learning.json', raw) as LearningFile;
    expect(g.links.map((l) => l.route)).toEqual([...raw.links.slice(0, links).map((l) => l.route), '/hoy']);
    expect(g.tuning.nextParams.every((id) => g.tuning.params.some((p) => p.id === id))).toBe(true);
    expect(g.updates.maxGapHours).toBeUndefined();
    expect(g.updates.medianGapHours).toBeUndefined();

    const ids = JSON.parse(JSON.stringify(mockLearningFile(NOW))) as LearningFile;
    ids.tuning.history[0].paramId = '<img src=x>';
    const h = normalizeDataFile('learning.json', ids) as LearningFile;
    expect(h.tuning.history).toHaveLength(mockLearningFile(NOW).tuning.history.length - 1);
  });

  it('updates.recordedSince: se conserva si es coherente; un archivo anterior al campo usa la publicación más antigua', () => {
    const raw = JSON.parse(JSON.stringify(mockLearningFile(NOW, { buildDays: 2 }))) as LearningFile;
    const builds = raw.updates.recentBuilds;
    expect((normalizeDataFile('learning.json', JSON.parse(JSON.stringify(raw))) as LearningFile).updates.recordedSince).toBe(raw.updates.recordedSince);
    // anterior al campo: la más antigua de recentBuilds (lo único que consta), aunque vengan desordenadas
    const old = JSON.parse(JSON.stringify(raw)) as LearningFile;
    delete (old.updates as Partial<LearningFile['updates']>).recordedSince;
    old.updates.recentBuilds = [...builds].reverse();
    expect((normalizeDataFile('learning.json', old) as LearningFile).updates.recordedSince).toBe(builds[builds.length - 1]);
    // sin publicaciones: generatedAt
    const none = JSON.parse(JSON.stringify(old)) as LearningFile;
    none.updates.recentBuilds = [];
    expect((normalizeDataFile('learning.json', none) as LearningFile).updates.recordedSince).toBe(raw.updates.generatedAt);
    // basura o posterior a una publicación conocida: nunca más tarde que la publicación más antigua
    for (const bad of ['ayer', 7, builds[0]]) {
      const x = JSON.parse(JSON.stringify(raw)) as LearningFile;
      (x.updates as unknown as Record<string, unknown>).recordedSince = bad;
      expect((normalizeDataFile('learning.json', x) as LearningFile).updates.recordedSince).toBe(builds[builds.length - 1]);
    }
  });

  it('bloque de portada: cifras incoherentes se descartan', () => {
    const learning = homeLearning(mockLearningFile(NOW));
    const ok = normalizeDataFile('home.json', { generatedAt: '2026-12-03T12:00:00Z', learning }) as HomeFile;
    expect(ok.learning).toEqual(learning);
    const bad = normalizeDataFile('home.json', {
      generatedAt: '2026-12-03T12:00:00Z',
      learning: { settled: 10, live7: { n: 5, accuracy: 2, rps: 0.2 }, lastRound: { id: 'r', at: 'nunca' } },
    }) as HomeFile;
    expect(bad.learning).toEqual({ settled: 10 });
    // últimos 7 días con más partidos que el total liquidado: se descarta
    const live7 = normalizeDataFile('home.json', { generatedAt: '2026-12-03T12:00:00Z', learning: { settled: 10, live7: { n: 50, accuracy: 0.5, rps: 0.2 } } }) as HomeFile;
    expect(live7.learning).toEqual({ settled: 10 });
    expect((normalizeDataFile('home.json', { generatedAt: '2026-12-03T12:00:00Z', learning: 'x' }) as HomeFile).learning).toBeUndefined();
  });
});
