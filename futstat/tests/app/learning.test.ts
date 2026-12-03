/**
 * «Aprendizaje» en la app: normalización defensiva de learning.json y de HomeFile.learning (src/app/lib/sanitize.ts).
 * La app nunca presenta como mejora o adopción algo que no cumple la regla, aunque el archivo lo diga.
 */
import { describe, expect, it } from 'vitest';
import type { HomeFile, LearningFile } from '../../src/types/data';
import { normalizeDataFile } from '../../src/app/lib/sanitize';
import { mockLearningFile } from '../../scripts/mock-learning';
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
    expect(g.tuning.rounds[0].tested.find((t) => t.paramId === adopted.paramId && t.to === adopted.to)!.decision).toBe('sin datos');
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

  it('bloque de portada: cifras incoherentes se descartan', () => {
    const learning = homeLearning(mockLearningFile(NOW));
    const ok = normalizeDataFile('home.json', { generatedAt: '2026-12-03T12:00:00Z', learning }) as HomeFile;
    expect(ok.learning).toEqual(learning);
    const bad = normalizeDataFile('home.json', {
      generatedAt: '2026-12-03T12:00:00Z',
      learning: { settled: 10, live7: { n: 5, accuracy: 2, rps: 0.2 }, lastRound: { id: 'r', at: 'nunca' } },
    }) as HomeFile;
    expect(bad.learning).toEqual({ settled: 10 });
    expect((normalizeDataFile('home.json', { generatedAt: '2026-12-03T12:00:00Z', learning: 'x' }) as HomeFile).learning).toBeUndefined();
  });
});
