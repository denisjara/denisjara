/**
 * Página «Aprendizaje»: render de sus bloques (src/app/pages/learning/parts.tsx) con react-dom/server. Textos que
 * deben cuadrar con los datos (nota de semanas poco fiables, registro sin liquidar, «Guardadas», enmiendas, «Cómo
 * aprende») y textos largos sin espacios que se parten en vez de ensanchar la página en el móvil.
 */
const PREV_TZ = process.env.TZ;
process.env.TZ = 'America/Bogota';

import path from 'node:path';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterAll, describe, expect, it } from 'vitest';
import type { LearningFile, LearningLive, LearningParam, LearningRound, LearningTuning, LearningUpdates, LearningWeek } from '../../src/types/data';
import { normalizeDataFile } from '../../src/app/lib/sanitize';
import { MIN_WEEK_N, VOIDED_NOTE, accuracyHint } from '../../src/app/lib/learning';
import { mockLearningFile } from '../../scripts/mock-learning';

afterAll(() => {
  if (PREV_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = PREV_TZ;
});

/**
 * El componente (.tsx) se carga en tiempo de ejecución: tsconfig.node.json (que compila tests/) no tiene JSX ni DOM,
 * y el componente ya lo comprueba tsconfig.app.json. Vitest sí transforma el .tsx.
 */
type Parts = {
  WeeksTable: (p: { weeks: LearningWeek[]; caption: string }) => ReactElement;
  LiveBlock: (p: { live: LearningLive }) => ReactElement;
  StatusHero: (p: { file: LearningFile; now: number }) => ReactElement;
  HowItLearns: (p: { notes: string[] }) => ReactElement;
  RuleList: (p: { rule: string[] }) => ReactElement | null;
  RoundsTimeline: (p: { rounds: LearningRound[] }) => ReactElement;
  ParamsList: (p: { params: LearningParam[]; history: LearningTuning['history'] }) => ReactElement;
  CadenceStrip: (p: { updates: LearningUpdates; now: number }) => ReactElement;
  BacktestBlock: (p: { backtest: LearningFile['backtest'] }) => ReactElement;
};
const P = (await import(path.resolve(__dirname, '../../src/app/pages/learning/parts.tsx'))) as Parts;

const NOW = new Date('2026-12-03T12:00:00Z');
const file = () => normalizeDataFile('learning.json', JSON.parse(JSON.stringify(mockLearningFile(NOW)))) as LearningFile;
const html = (el: ReactElement) => renderToStaticMarkup(createElement(MemoryRouter, null, el));
/** texto visible (sin etiquetas ni entidades) */
const text = (h: string) =>
  h
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

const wk = (from: string, n: number, partial?: boolean): LearningWeek => ({
  week: `2026-W${from.slice(8, 10)}`,
  from,
  to: from,
  n,
  accuracy: 0.5,
  rps: 0.2,
  brier: 0.56,
  logLoss: 1,
  ...(partial ? { partial: true } : {}),
});

describe('bloques de la página Aprendizaje', () => {
  it('nota de la tabla de semanas: «las dos» solo si se explican los dos tipos', () => {
    const note = (weeks: LearningWeek[]) => text(html(createElement(P.WeeksTable, { weeks, caption: 'Semanas' })));
    const onlyPartial = note([wk('2026-11-30', 41, true), wk('2026-11-23', 300)]);
    expect(onlyPartial).toMatch(/«En curso»: .*Se ve hueca en el gráfico y no fija su escala\./);
    expect(onlyPartial).not.toMatch(/Las dos|Pocos partidos/);

    const onlyFew = note([wk('2026-11-30', 300), wk('2026-11-23', MIN_WEEK_N - 5), wk('2026-11-16', MIN_WEEK_N - 2)]);
    expect(onlyFew).toMatch(/«Pocos partidos»: .*Se ven huecas en el gráfico y no fijan su escala\./);
    expect(onlyFew).not.toMatch(/Las dos|En curso/);

    const both = note([wk('2026-11-30', 41, true), wk('2026-11-23', MIN_WEEK_N - 5)]);
    expect(both).toMatch(/«En curso»: .*«Pocos partidos»: .*Las dos se ven huecas en el gráfico y no fijan su escala\./);

    expect(note([wk('2026-11-30', 300), wk('2026-11-23', 300)])).not.toMatch(/huecas?/);
  });

  it('registro sin liquidar y solo anuladas: «Ninguna predicción…», nunca «Hay 0 predicciones»', () => {
    const live = { ...file().live, records: 3, settled: 0, pending: 0, voided: 3, since: '2026-12-01T12:00:00Z', weeks: [], trend: [] };
    const t = text(html(createElement(P.LiveBlock, { live })));
    expect(t).toMatch(/Ninguna predicción guardada espera su resultado: 3 anuladas, que no cuentan/);
    expect(t).not.toMatch(/Hay 0/);
    expect(t).toContain(VOIDED_NOTE);
    const waiting = text(html(createElement(P.LiveBlock, { live: { ...live, records: 5, pending: 5, voided: 0 } })));
    expect(waiting).toMatch(/Hay 5 predicciones guardadas antes del partido esperando su resultado/);
  });

  it('«Guardadas» con registros pero sin fecha de inicio válida: nunca «aún sin registros»', () => {
    const f = file();
    f.live = { ...f.live, records: 4, settled: 0, pending: 4, voided: 0, since: undefined, weeks: [], trend: [] };
    const t = text(html(createElement(P.StatusHero, { file: f, now: NOW.getTime() })));
    expect(t).toMatch(/Guardadas 4 antes del partido /);
    expect(t).not.toMatch(/aún sin registros/);
    const empty = { ...f, live: { ...f.live, records: 0, pending: 0 } };
    expect(text(html(createElement(P.StatusHero, { file: empty, now: NOW.getTime() })))).toMatch(/Guardadas 0 aún sin registros/);
  });

  it('«Cómo aprende» y las enmiendas cuadran con lo publicado (últimas 12 rondas; la enmienda 1 ya rige r-2026-12-03)', () => {
    const how = text(html(createElement(P.HowItLearns, { notes: [] })));
    expect(how).toMatch(/Todas las revisiones quedan registradas, también las que no cambian nada \(que son la mayoría\); aquí se muestran las últimas 12\./);
    expect(how).not.toMatch(/revisiones se publican/);
    const rules = text(html(createElement(P.RuleList, { rule: file().tuning.rule })!));
    expect(rules).toMatch(/Enmienda 1 · 3-dic-2026, escrita tras una ejecución local de prueba de r-2026-12-03 \(que no adoptó nada\); la ronda publicada ya se rigió por ella/);
    expect(rules).not.toMatch(/tras la primera ronda/);
  });

  it('textos largos sin espacios (id de ronda, grupo, objetivo, parámetro, tendencia) se parten en vez de ensanchar la página', () => {
    const f = file();
    const round = f.tuning.rounds[0];
    const long = (c: string, n: number) => c.repeat(n);
    const rounds = [{ ...round, id: long('R', 60), tested: round.tested.map((t) => ({ ...t, label: long('G', 120), target: long('T', 300) })) }];
    const tl = html(createElement(P.RoundsTimeline, { rounds }));
    for (const s of [long('R', 60), long('G', 120), `Objetivo: error de ${long('T', 300)}`]) {
      const at = tl.indexOf(s);
      expect(at, s.slice(0, 20)).toBeGreaterThan(0);
      const open = tl.lastIndexOf('<span class="', at);
      expect(tl.slice(open, at)).toMatch(/min-w-0[^"]*\[overflow-wrap:anywhere\]/);
    }
    const pl = html(createElement(P.ParamsList, { params: [{ ...f.tuning.params[0], label: long('P', 120) }], history: [] }));
    const at = pl.indexOf(long('P', 120));
    expect(pl.slice(pl.lastIndexOf('<span class="', at), at)).toMatch(/\[overflow-wrap:anywhere\]/);
    const hero = html(createElement(P.StatusHero, { file: { ...f, live: { ...f.live, trend: [{ ...f.live.trend[0], text: long('X', 300) }] } }, now: NOW.getTime() }));
    const ht = hero.indexOf(long('X', 300));
    expect(hero.slice(hero.lastIndexOf('<span class="', hero.lastIndexOf('<span class="', ht) - 1), ht)).toMatch(/\[overflow-wrap:anywhere\]/);
  });

  it('ritmo de publicación: una etiqueta por día que cabe, todas las líneas de medianoche', () => {
    const now = Date.parse('2026-12-03T16:10:00Z');
    const recentBuilds = Array.from({ length: 42 }, (_, i) => new Date(now - 5 * 60_000 - i * 4 * 3_600_000).toISOString());
    const f = file();
    const svg = html(createElement(P.CadenceStrip, { updates: { ...f.updates, recentBuilds, generatedAt: recentBuilds[0] }, now }));
    const dashed = (svg.match(/stroke-dasharray="2 3"/g) ?? []).length;
    const labels = [...svg.matchAll(/<text x="([\d.]+)"[^>]*>([^<]+)<\/text>/g)].map((m) => ({ x: Number(m[1]), t: m[2] }));
    expect(dashed).toBeGreaterThanOrEqual(6);
    // el render en servidor usa el ancho por defecto (600 px): caben todas, en orden y sin pisarse
    expect(labels).toHaveLength(dashed);
    for (let i = 1; i < labels.length; i++) expect(labels[i].x).toBeGreaterThan(labels[i - 1].x + labels[i - 1].t.length * 6);
  });

  it('«Acierto 1X2» compara modelo y mercado en los MISMOS partidos con cuota (en vivo y reconstruido)', () => {
    // el caso del hallazgo: el modelo acierta 66,7 % en 3 partidos, pero en los 2 con cuota empata con el mercado
    const market = { n: 2, accuracy: 0.5, modelAccuracy: 0.5, rps: 0.28105, modelRps: 0.28022 };
    const totals = { n: 3, accuracy: 0.66667, rps: 0.204, brier: 0.439, logLoss: 0.9, market };
    expect(accuracyHint(totals)).toBe('mod. 50,0% · merc. 50,0% (2 p.)');
    expect(accuracyHint({})).toBe('sin cuotas');
    expect(accuracyHint({ market: { ...market, n: 0 } })).toBe('sin cuotas');

    const f = file();
    const live = text(html(createElement(P.LiveBlock, { live: { ...f.live, totals } })));
    expect(live).toMatch(/Acierto 1X2 66,7% mod\. 50,0% · merc\. 50,0% \(2 p\.\)/);
    expect(live).toMatch(/RPS 0,204 mod\. 0,280 · merc\. 0,281/);
    expect(live).not.toMatch(/mercado 50,0%/);
    const noOdds = text(html(createElement(P.LiveBlock, { live: { ...f.live, totals: { ...totals, market: undefined } } })));
    expect(noOdds).toMatch(/Acierto 1X2 66,7% sin cuotas/);

    // backtest: 53,5 % en 3.416 partidos; en los 3.172 con cuota, modelo 53,8 % y mercado 53,6 %
    const bt = { ...f.backtest, totals: { n: 3416, accuracy: 0.53513, rps: 0.198, brier: 0.575, logLoss: 0.97, market: { n: 3172, accuracy: 0.53562, modelAccuracy: 0.53846, rps: 0.196, modelRps: 0.197 } } };
    const b = text(html(createElement(P.BacktestBlock, { backtest: bt })));
    expect(b).toMatch(/Acierto 1X2 53,5% mod\. 53,8% · merc\. 53,6% \(3\.172 p\.\)/);
    expect(text(html(createElement(P.BacktestBlock, { backtest: { ...bt, totals: { ...bt.totals, market: undefined } } })))).toMatch(/Acierto 1X2 53,5% sin cuotas/);
  });

  it('«Por versión del modelo»: un día, una fecha; un tramo se puede partir tras el guion, nunca dentro de una fecha', () => {
    const f = file();
    const v = f.live.byVersion[0];
    expect(v).toBeDefined();
    const one = html(createElement(P.LiveBlock, { live: { ...f.live, byVersion: [{ ...v, from: '2026-12-03', to: '2026-12-03' }] } }));
    expect(one).toContain('<span class="whitespace-nowrap">jue 3 dic</span>');
    expect(text(one)).not.toMatch(/jue 3 dic – jue 3 dic/);
    const span = html(createElement(P.LiveBlock, { live: { ...f.live, byVersion: [{ ...v, from: '2026-11-30', to: '2026-12-03' }] } }));
    expect(span).toContain('<span class="whitespace-nowrap">lun 30 nov –</span> <span class="whitespace-nowrap">jue 3 dic</span>');
    // la rejilla Calibración | versión: a partes desiguales desde xl (las seis columnas caben a 1280 px), iguales desde 2xl
    expect(span).toContain('xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] 2xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]');
  });
});
