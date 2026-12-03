/**
 * Cadencia de actualización en los textos de la web: el sitio se publica aproximadamente cada hora (el «latido»
 * lanza la actualización cuando la web publicada tiene 60 min), así que ningún texto puede decir que los datos se
 * actualizan «a diario» / «cada día» ni mandar a esperar a la «próxima actualización diaria». Los usos legítimos de
 * «día» (pronósticos del día, partidos del día, «cada día se predijo con datos anteriores») no cuentan.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../..');
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');

/** Afirmaciones de cadencia diaria (y no cualquier «día»). */
const DAILY_CADENCE = [
  /actualiza\w*\s+(?:a diario|cada d[ií]a|diariamente)/i,
  /actualizaci[oó]n(?:es)? diarias?/i,
  /(?:recalcula|ejecuta|genera|publica)\w*\b[^.]{0,60}?\b(?:a diario|cada d[ií]a|diariamente)/i,
  /(?:an[aá]lisis|ranking|estado de forma) diari[oa]/i,
  /cada 24 ?h/i,
];
const dailyClaims = (s: string) => DAILY_CADENCE.flatMap((re) => s.match(new RegExp(re.source, `${re.flags}g`)) ?? []);

/** Archivos de este cambio (los demás los revisa su responsable). */
const FILES = [
  'index.html',
  'src/app/layout/AppShell.tsx',
  'src/app/pages/ModelPage.tsx',
  'src/app/pages/extra/ModelSections.tsx',
  'src/app/pages/ValuePage.tsx',
  'src/app/components/States.tsx',
  'src/app/pages/competition/CompetitionPage.tsx',
  'src/app/pages/team/TeamPage.tsx',
  'src/app/pages/PlayersPage.tsx',
  'src/app/pages/Combo6Page.tsx',
  'src/app/pages/combo6/parts.tsx',
  'pipeline/publish/methodology.ts',
  // integración: los que quedaban fuera de este cambio
  'package.json',
  'src/app/pages/match/MatchPage.tsx',
  'src/app/pages/competition/tabs/ModelTab.tsx',
  'src/app/pages/competition/tabs/SimulationTab.tsx',
  'src/app/pages/competition/tabs/PlayersTab.tsx',
];

describe('cadencia: «aproximadamente cada hora», nunca «a diario»', () => {
  it('el detector reconoce las frases antiguas y deja en paz los usos legítimos de «día»', () => {
    for (const bad of [
      'Datos de ESPN (API pública), actualizados a diario.',
      'Los datos se actualizan cada día.',
      'backtest walk-forward que se recalcula a diario',
      'Todo el proceso se ejecuta automáticamente cada día.',
      'Valor esperado · actualizado a diario',
      'Vuelve tras la próxima actualización diaria.',
      'analítica y predicción de fútbol actualizada a diario',
      'Estado de forma · análisis diario',
      'Ranking diario de forma',
      'Los análisis completos se generan cada día para los partidos',
    ]) {
      expect(dailyClaims(bad), bad).not.toEqual([]);
    }
    for (const ok of [
      'Pronósticos del día',
      'Hoy se disputan 26 partidos del día',
      'cada día se predijo solo con datos anteriores y se resolvió a los 90 minutos',
      'la misma regla de cada día aplicada a días pasados',
      'Selección diaria: puntuación 0–100',
      'Datos de ESPN (API pública), actualizados aproximadamente cada hora.',
    ]) {
      expect(dailyClaims(ok), ok).toEqual([]);
    }
  });

  it.each(FILES)('%s no promete una actualización diaria', (f) => {
    expect(dailyClaims(read(f))).toEqual([]);
  });

  it('ningún archivo de src/ (ni index.html ni package.json) promete una actualización diaria', () => {
    const walk = (dir: string): string[] =>
      fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
        const rel = `${dir}/${e.name}`;
        return e.isDirectory() ? walk(rel) : /\.(?:tsx?|html|json)$/.test(e.name) ? [rel] : [];
      });
    const files = [...walk('src'), 'index.html', 'package.json'];
    expect(files.length).toBeGreaterThan(50);
    const hits = files.flatMap((f) => dailyClaims(read(f)).map((c) => `${f}: ${c}`));
    expect(hits).toEqual([]);
  });

  it('pestañas de la competición: métricas, simulación y forma sin cadencia diaria', () => {
    expect(read('src/app/pages/competition/tabs/ModelTab.tsx')).toContain('Métricas recalculadas en cada actualización (aproximadamente cada hora).');
    expect(read('src/app/pages/competition/tabs/SimulationTab.tsx')).toContain(
      'Las probabilidades se recalculan en cada actualización (aproximadamente cada hora) con los resultados nuevos.',
    );
    expect(read('src/app/pages/competition/tabs/PlayersTab.tsx')).toContain('eyebrow="Estado de forma"');
    expect(JSON.parse(read('package.json')).description).toContain('actualizado aproximadamente cada hora');
  });

  it('los textos corregidos dicen la cadencia real', () => {
    expect(read('src/app/layout/AppShell.tsx')).toContain("Datos de {meta?.dataSource ?? 'ESPN'}, actualizados aproximadamente cada hora.");
    expect(read('index.html')).toMatch(/<meta name="description" content="[^"]*actualizada aproximadamente cada hora[^"]*"/);
    const model = read('src/app/pages/ModelPage.tsx');
    expect(model).toContain('Todo el proceso se ejecuta automáticamente en cada actualización (aproximadamente cada hora).');
    expect(model).toContain('backtest walk-forward que se recalcula en cada actualización (aproximadamente cada hora).');
    expect(read('src/app/pages/ValuePage.tsx')).toContain('eyebrow="Valor esperado · actualizado aprox. cada hora"');
    expect(read('src/app/pages/PlayersPage.tsx')).toContain('Vuelve tras la próxima actualización (aproximadamente cada hora).');
    for (const f of ['src/app/pages/competition/CompetitionPage.tsx', 'src/app/pages/team/TeamPage.tsx']) {
      expect(read(f)).toContain('Los datos se actualizan aproximadamente cada hora.');
    }
  });

  it('ErrorState «no encontrado» (partido, equipo o competición sin publicar) dice «aproximadamente cada hora»', async () => {
    type States = { ErrorState: (p: { error?: unknown; compact?: boolean; home?: boolean }) => ReactElement };
    type Data = { DataError: new (message: string, url: string, kind: string, status?: number) => Error };
    // .tsx en tiempo de ejecución: tsconfig.node.json (que compila tests/) no tiene JSX ni DOM
    const { ErrorState } = (await import(path.join(ROOT, 'src/app/components/States.tsx'))) as States;
    const { DataError } = (await import(path.join(ROOT, 'src/app/lib/data.ts'))) as Data;
    const html = (el: ReactNode) => renderToStaticMarkup(createElement(MemoryRouter, null, el));
    const notFound = html(createElement(ErrorState, { error: new DataError('Datos no encontrados.', 'matches/1.json', 'not-found', 404) }));
    expect(notFound).toContain('Este análisis todavía no se ha publicado. Los datos se actualizan aproximadamente cada hora.');
    expect(dailyClaims(notFound)).toEqual([]);
  });
});
