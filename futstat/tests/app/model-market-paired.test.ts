/**
 * Modelo frente a mercado en los MISMOS partidos (hallazgo: /modelo comparaba el RPS del modelo en los 4.422 partidos
 * con el del mercado en los 3.302 con cuotas, «queda un 3,0% peor que el mercado (en los 3.302 partidos con cuotas)»,
 * cuando en esos partidos la diferencia era de ~0,3 %). El backtest publica `modelOnMarket` (el modelo en los partidos
 * con cuotas) y /modelo y la pestaña Modelo de cada competición lo usan para la pista y el veredicto.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeBacktests, runBacktest, type BacktestItem } from '../../pipeline/analytics/backtest';
import { confidenceSection } from '../../pipeline/publish/methodology';
import type { MatchRecord } from '../../pipeline/types';
import { validateDataDir } from '../../scripts/validate-data';
import { scoreSet } from '../../src/lib/models';
import type { BacktestSummary, CompetitionFile, HomeFile, MetaFile, ModelFile, Prob1X2 } from '../../src/types/data';

const ROOT = path.resolve(__dirname, '../..');

// ---------------------------------------------------------------------------
// Pipeline
// ---------------------------------------------------------------------------
const team = (id: string) => ({ id, name: id, short: id, abbr: id.slice(0, 3).toUpperCase() });
function item(i: number, p: Prob1X2, score: [number, number], closing?: [number, number, number]): BacktestItem {
  const match = {
    id: String(1000 + i),
    compId: 'liga',
    season: 2026,
    currentSeason: true,
    date: new Date(Date.UTC(2026, 9, 1 + i, 18)).toISOString(),
    status: 'finished',
    home: team(`h${i}`),
    away: team(`a${i}`),
    score: { home: score[0], away: score[1] },
  } as MatchRecord;
  return { match, pred: { p }, ...(closing ? { closing: { home: closing[0], draw: closing[1], away: closing[2] } } : {}) };
}
const outcome = (s: [number, number]) => (s[0] > s[1] ? 0 : s[0] === s[1] ? 1 : 2) as 0 | 1 | 2;

describe('runBacktest / mergeBacktests: modelOnMarket', () => {
  // 3 partidos con cuotas en los que el modelo va bien y 3 sin cuotas en los que falla: modelo global peor que en el subconjunto
  const good: Prob1X2 = { home: 0.7, draw: 0.2, away: 0.1 };
  const bad: Prob1X2 = { home: 0.1, draw: 0.2, away: 0.7 };
  const rows: [Prob1X2, [number, number], [number, number, number] | undefined][] = [
    [good, [2, 0], [1.6, 4, 6]],
    [good, [1, 0], [1.5, 4.2, 7]],
    [good, [0, 0], [1.7, 3.8, 5]],
    [bad, [3, 1], undefined],
    [bad, [2, 1], undefined],
    [bad, [1, 0], undefined],
  ];
  const items = rows.map(([p, s, c], i) => item(i, p, s, c));
  const bt = runBacktest(items, { home: 0.45, draw: 0.27, away: 0.28 });

  it('el modelo en los partidos con cuotas es el modelo puntuado solo en esos partidos', () => {
    expect(bt.matches).toBe(6);
    expect(bt.marketMatches).toBe(3);
    const subset = scoreSet(rows.slice(0, 3).map(([p, s]) => ({ p, outcome: outcome(s) })));
    expect(bt.modelOnMarket!.rps).toBeCloseTo(subset.rps, 4);
    expect(bt.modelOnMarket!.accuracy).toBeCloseTo(subset.accuracy, 4);
    expect(bt.model.rps).toBeGreaterThan(bt.modelOnMarket!.rps); // el global incluye los 3 sin cuotas
  });

  it('sin cuotas no hay mercado ni modelOnMarket', () => {
    const none = runBacktest(items.slice(3), { home: 0.45, draw: 0.27, away: 0.28 });
    expect(none.market).toBeUndefined();
    expect(none.modelOnMarket).toBeUndefined();
  });

  it('mergeBacktests pondera modelOnMarket por los partidos con cuotas, como el mercado', () => {
    const s = (rps: number) => ({ brier: 0.6, logLoss: 1, rps, accuracy: 0.5 });
    const a = { ...bt, matches: 100, marketMatches: 10, model: s(0.2), market: s(0.19), modelOnMarket: s(0.18) } as BacktestSummary;
    const b = { ...bt, matches: 100, marketMatches: 30, model: s(0.2), market: s(0.21), modelOnMarket: s(0.22) } as BacktestSummary;
    const m = mergeBacktests([a, b])!;
    expect(m.marketMatches).toBe(40);
    expect(m.market!.rps).toBeCloseTo((0.19 * 10 + 0.21 * 30) / 40, 4);
    expect(m.modelOnMarket!.rps).toBeCloseTo((0.18 * 10 + 0.22 * 30) / 40, 4);
    // si alguno con mercado no lo trae, no se mezclan conjuntos distintos
    expect(mergeBacktests([a, { ...b, modelOnMarket: undefined }])!.modelOnMarket).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Validador
// ---------------------------------------------------------------------------
describe('validate-data: market y modelOnMarket van juntos', () => {
  it('un backtest con mercado sin modelOnMarket no pasa', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'futstat-paired-'));
    try {
      fs.cpSync(path.join(ROOT, 'public/mock-data'), tmp, { recursive: true });
      const ok = validateDataDir(tmp, { sanity: false }).errors.filter((e) => /modelOnMarket/.test(e));
      expect(ok).toEqual([]);
      const file = path.join(tmp, 'model.json');
      const model = JSON.parse(fs.readFileSync(file, 'utf8')) as ModelFile;
      expect(model.backtest.modelOnMarket).toBeDefined();
      delete model.backtest.modelOnMarket;
      fs.writeFileSync(file, JSON.stringify(model));
      const errs = validateDataDir(tmp, { sanity: false }).errors.join('\n');
      expect(errs).toMatch(/backtest\.modelOnMarket: falta el modelo en los partidos con cuotas/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Interfaz
// ---------------------------------------------------------------------------
type AnyComp = (p: Record<string, unknown>) => ReactElement | null;
const ModelPage = ((await import(path.join(ROOT, 'src/app/pages/ModelPage.tsx'))) as { default: AnyComp }).default;
const HomePage = ((await import(path.join(ROOT, 'src/app/pages/HomePage.tsx'))) as { default: AnyComp }).default;
const { ModelTab } = (await import(path.join(ROOT, 'src/app/pages/competition/tabs/ModelTab.tsx'))) as { ModelTab: AnyComp };
const { fetchJson, invalidateJson } = (await import(path.join(ROOT, 'src/app/lib/data.ts'))) as {
  fetchJson: (p: string) => Promise<unknown>;
  invalidateJson: (p?: string) => void;
};
const html = (el: ReactNode, url = '/') => renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [url] }, el));
const text = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const readMock = <T>(f: string): T => JSON.parse(fs.readFileSync(path.join(ROOT, 'public/mock-data', f), 'utf8')) as T;

/** Cifras del hallazgo (model.json desplegado): modelo 0,2024 en 4.422, mercado 0,1965 en 3.302, modelo 0,197 en esos. */
function deployedBacktest(base: BacktestSummary, paired = true): BacktestSummary {
  return {
    ...base,
    matches: 4422,
    marketMatches: 3302,
    model: { brier: 0.5951, logLoss: 1.0011, rps: 0.2024, accuracy: 0.5267 },
    market: { brier: 0.578, logLoss: 0.975, rps: 0.1965, accuracy: 0.54 },
    baseline: { brier: 0.645, logLoss: 1.068, rps: 0.2311, accuracy: 0.451 },
    modelOnMarket: paired ? { brier: 0.5801, logLoss: 0.979, rps: 0.1971, accuracy: 0.538 } : undefined,
  };
}

beforeEach(() => invalidateJson());
afterEach(() => {
  vi.unstubAllGlobals();
  invalidateJson();
});

async function renderModel(bt: BacktestSummary, url = '/modelo', perCompetition?: ModelFile['perCompetition']) {
  const model = readMock<ModelFile>('model.json');
  model.backtest = bt;
  if (perCompetition) model.perCompetition = perCompetition;
  vi.stubGlobal('fetch', async (url: string) =>
    String(url).endsWith('/model.json') ? new Response(JSON.stringify(model), { status: 200, headers: { 'content-type': 'application/json' } }) : new Response('no', { status: 404 }),
  );
  await fetchJson('model.json');
  return text(html(createElement(ModelPage), url));
}

describe('/modelo: veredicto y pistas en los mismos partidos', () => {
  it('veredicto con el modelo en los 3.302 partidos con cuotas (≈ igual), no con el de los 4.422 (−3,0 %)', async () => {
    const out = await renderModel(deployedBacktest(readMock<ModelFile>('model.json').backtest));
    expect(out).toContain('y, en los 3.302 partidos con cuotas, queda prácticamente igual que el mercado de cierre (en esos partidos, RPS del modelo 0,197 y del mercado 0,197)');
    expect(out).not.toContain('3,0% peor');
    expect(out).not.toMatch(/\(en los 3\.302 partidos con cuotas\)/);
    expect(out).toContain('Con cuota: mod. 53,8% · merc. 54,0%');
    expect(out).toContain('Con cuota: mod. 0,197 · merc. 0,197');
    expect(out).not.toContain('Mercado 54,0% · base');
    expect(out).toContain('+7,6 pp vs base'); // la base, en la variación de la tarjeta
  });

  it('sin modelOnMarket (archivo anterior): ni veredicto frente al mercado ni pista que los empareje', async () => {
    const out = await renderModel(deployedBacktest(readMock<ModelFile>('model.json').backtest, false));
    expect(out).not.toContain('mercado de cierre (');
    expect(out).not.toMatch(/peor que el mercado|mejor que el mercado|igual que el mercado/);
    expect(out).toContain('Mercado 54,0%, solo con cuota');
  });
});

describe('/modelo, pestaña Competiciones: «vs mercado» en los mismos partidos', () => {
  it('−0,3 % (0,1971 frente a 0,1965), no −3,0 % (0,2024 de todos los partidos)', async () => {
    const base = readMock<ModelFile>('model.json');
    const bt = deployedBacktest(base.backtest);
    const out = await renderModel(bt, '/modelo?tab=competiciones', [{ compId: 'laliga', compName: 'LaLiga', backtest: bt }]);
    expect(out).toContain('−0,3%');
    expect(out).not.toContain('−3,0%');
  });
});

describe('portada: la tarjeta «Acierto 1X2» no pone al lado un mercado de otros partidos', () => {
  async function renderHomeWith(mh: HomeFile['modelHeadline']) {
    const home = readMock<HomeFile>('home.json');
    const meta = readMock<MetaFile>('meta.json');
    home.modelHeadline = mh;
    vi.stubGlobal('fetch', async (url: string) => {
      const body = String(url).endsWith('/home.json') ? home : String(url).endsWith('/meta.json') ? meta : undefined;
      return body ? new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }) : new Response('no', { status: 404 });
    });
    await fetchJson('meta.json');
    await fetchJson('home.json');
    return text(html(createElement(HomePage)));
  }

  it('«RPS 0,202» del modelo, sin «· mercado 0,197» (antes: 4.422 partidos frente a 3.302)', async () => {
    const out = await renderHomeWith({ matches: 4422, accuracy: 0.5267, rps: 0.2024, marketRps: 0.1965 });
    expect(out).toContain('RPS 0,202');
    expect(out).not.toMatch(/RPS 0,202 · mercado/);
    expect(out).not.toContain('0,197');
  });
});

describe('metodología: el acierto del mercado, junto al del modelo en los mismos partidos', () => {
  it('«en los 3302 partidos con cuotas de cierre, 53,8 %, y el mercado en esos mismos, 54,0 %»', () => {
    const base = readMock<ModelFile>('model.json');
    const body = confidenceSection(undefined, deployedBacktest(base.backtest)).body[0];
    expect(body).toMatch(/acierta 52,7 % de las veces \(en los 3\.?302 partidos con cuotas de cierre, 53,8 %, y el mercado en esos mismos, 54,0 %\)/);
    expect(confidenceSection(undefined, deployedBacktest(base.backtest, false)).body[0]).toContain('(el mercado de cierre, 54,0 %, solo en los partidos con cuotas)');
  });
});

describe('pestaña Modelo de la competición', () => {
  const comp = readMock<CompetitionFile>('competitions/laliga.json');
  const render = (bt: BacktestSummary) => text(html(createElement(ModelTab, { data: { ...structuredClone(comp), backtest: bt } })));

  it('pistas emparejadas y «1 apuesta» en singular', () => {
    const bt = deployedBacktest(comp.backtest!);
    bt.roi = { bets: 1, staked: 1, profit: -1, roi: -1, hitRate: 0, avgOdds: 2.1 };
    const out = render(bt);
    expect(out).toContain('Con cuota: mod. 54% · merc. 54%');
    expect(out).toContain('Con cuota: mod. 0,197 · merc. 0,197');
    expect(out).toContain('1 apuesta · −1,00 u');
    expect(out).toContain('Con solo 1 apuesta el ROI tiene mucha varianza');
    expect(out).not.toMatch(/\b1 apuestas\b/);
  });

  it('con varias apuestas, en plural', () => {
    const bt = deployedBacktest(comp.backtest!);
    bt.roi = { bets: 12, staked: 12, profit: 1.2, roi: 0.1, hitRate: 0.5, avgOdds: 2.1 };
    const out = render(bt);
    expect(out).toContain('12 apuestas · +1,20 u');
    expect(out).toContain('Con solo 12 apuestas el ROI');
  });
});
