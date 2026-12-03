/**
 * «Ritmo de actualización» y «Publicado» con un registro de publicaciones más corto que sus ventanas
 * (updates.recordedSince): las cifras dicen desde cuándo cuentan, el tramo anterior de la tira se marca «sin registro»
 * y, con 7 días o más de registro, todo se ve como siempre. Horas en la zona local (aquí, Madrid: UTC+1 en diciembre).
 */
const PREV_TZ = process.env.TZ;
process.env.TZ = 'Europe/Madrid';

import path from 'node:path';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterAll, describe, expect, it } from 'vitest';
import type { LearningFile, LearningUpdates } from '../../src/types/data';
import { normalizeDataFile } from '../../src/app/lib/sanitize';
import {
  beforeSinceText,
  cadenceCaption,
  cadenceCoverage,
  cadenceWindowText,
  last24hText,
  medianNoteText,
  recordedSinceTime,
  sinceClockText,
} from '../../src/app/lib/learning';
import { mockLearningFile } from '../../scripts/mock-learning';

afterAll(() => {
  if (PREV_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = PREV_TZ;
});

type Parts = {
  CadenceStrip: (p: { updates: LearningUpdates; now: number }) => ReactElement;
  StatusHero: (p: { file: LearningFile; now: number }) => ReactElement;
};
const P = (await import(path.resolve(__dirname, '../../src/app/pages/learning/parts.tsx'))) as Parts;

const html = (el: ReactElement) => renderToStaticMarkup(createElement(MemoryRouter, null, el));
const text = (h: string) =>
  h
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
const aria = (h: string) => /role="img" aria-label="([^"]*)"/.exec(h)?.[1] ?? '';

/** El caso del hallazgo: el registro empezó a las 15:34Z (16:34 en Madrid) del mismo día. */
const NOW = Date.parse('2026-12-03T22:28:00Z');
const SHORT: LearningUpdates = {
  generatedAt: '2026-12-03T22:17:47.614Z',
  dataUpdatedAt: '2026-12-03T22:17:30.711Z',
  recentBuilds: ['2026-12-03T22:17:47.614Z', '2026-12-03T21:40:47.901Z', '2026-12-03T20:40:05.907Z', '2026-12-03T15:34:31.703Z'],
  recordedSince: '2026-12-03T15:34:31.703Z',
  medianGapHours: 1.01,
  maxGapHours: 5.09,
};

/** Registro de 8 días, una publicación cada 4 h (el estado normal). */
function fullUpdates(now: number): LearningUpdates {
  const recentBuilds = Array.from({ length: 42 }, (_, i) => new Date(now - 5 * 60_000 - i * 4 * 3_600_000).toISOString());
  return { generatedAt: recentBuilds[0], recentBuilds, recordedSince: new Date(now - 8 * 86_400_000).toISOString(), medianGapHours: 4, maxGapHours: 4 };
}

describe('cobertura del registro de publicaciones', () => {
  it('horas locales: «las 16:34» el mismo día, «el mié 2 dic, 21:00» otro día', () => {
    expect(sinceClockText(Date.parse('2026-12-03T15:34:31Z'), NOW)).toBe('las 16:34');
    expect(sinceClockText(Date.parse('2026-12-02T20:00:00Z'), Date.parse('2026-12-03T10:00:00Z'))).toBe('el mié 2 dic, 21:00');
  });

  it('registro de menos de 24 h: mediana, hueco y recuento solo desde el inicio del registro', () => {
    const cov = cadenceCoverage(SHORT, NOW);
    expect(cov).toMatchObject({ since: Date.parse(SHORT.recordedSince), partialWindow: true, partialDay: true, sinceText: 'las 16:34' });
    expect(cadenceWindowText(cov)).toBe('desde las 16:34 (inicio del registro)');
    expect(last24hText(4, cov)).toBe('4 publicaciones desde las 16:34');
    expect(last24hText(1, cov)).toBe('1 publicación desde las 16:34');
    expect(medianNoteText(cov)).toBe('(mediana desde las 16:34)');
    expect(beforeSinceText(cov)).toBe('antes de las 16:34');
    expect(cadenceCaption(cov)).toMatch(/aquí se ve el ritmo real, con su peor hueco, pero solo desde las 16:34, cuando empezó este registro de publicaciones: lo anterior no consta\.$/);
  });

  it('registro de entre 1 y 7 días: la mediana dice desde cuándo; el recuento de 24 h es completo', () => {
    const now = Date.parse('2026-12-03T10:00:00Z');
    const u = { ...fullUpdates(now), recordedSince: '2026-11-30T19:05:00Z' };
    const cov = cadenceCoverage(u, now);
    expect(cov).toMatchObject({ partialWindow: true, partialDay: false, sinceText: 'el lun 30 nov, 20:05' });
    expect(cadenceWindowText(cov)).toBe('desde el lun 30 nov, 20:05 (inicio del registro)');
    expect(last24hText(6, cov)).toBe('6 publicaciones en 24 h');
    expect(beforeSinceText(cov)).toBe('antes del lun 30 nov, 20:05');
    // otro día, dentro de las 24 h
    const day = cadenceCoverage({ ...u, recordedSince: '2026-12-02T20:00:00Z' }, now);
    expect(last24hText(3, day)).toBe('3 publicaciones desde el mié 2 dic, 21:00');
  });

  it('7 días o más de registro: los textos de siempre', () => {
    const cov = cadenceCoverage(fullUpdates(NOW), NOW);
    expect(cov).toMatchObject({ partialWindow: false, partialDay: false });
    expect(cadenceWindowText(cov)).toBe('últimos 7 días');
    expect(last24hText(6, cov)).toBe('6 publicaciones en 24 h');
    expect(medianNoteText(cov)).toBe('(mediana)');
    expect(cadenceCaption(cov)).toBe(
      'Cada publicación descarga resultados y cuotas, reajusta el modelo y vuelve a guardar las predicciones de los próximos partidos. Las tareas programadas pueden retrasarse; aquí se ve el ritmo real, con su peor hueco.',
    );
    // exactamente 7 días antes de generatedAt: completo
    const u = fullUpdates(NOW);
    expect(cadenceCoverage({ ...u, recordedSince: new Date(Date.parse(u.generatedAt) - 7 * 86_400_000).toISOString() }, NOW).partialWindow).toBe(false);
  });

  it('sin recordedSince válido (archivo antiguo): la publicación más antigua; sin ninguna, generatedAt', () => {
    const old = { ...SHORT, recordedSince: '' };
    expect(recordedSinceTime(old)).toBe(Date.parse('2026-12-03T15:34:31.703Z'));
    expect(recordedSinceTime({ ...old, recentBuilds: [] })).toBe(Date.parse(SHORT.generatedAt));
    expect(Number.isNaN(recordedSinceTime({ recordedSince: 'x', recentBuilds: [], generatedAt: 'y' }))).toBe(true);
    const cov = cadenceCoverage({ recordedSince: 'x', recentBuilds: [], generatedAt: 'y' }, NOW);
    expect(cov).toMatchObject({ partialWindow: false, partialDay: false, sinceText: '' });
  });
});

describe('«Ritmo de actualización» y «Publicado» en la página', () => {
  it('registro de unas horas: «desde las 16:34», tramo «sin registro» rayado y pie honesto', () => {
    const h = html(createElement(P.CadenceStrip, { updates: SHORT, now: NOW }));
    const t = text(h);
    expect(t).toMatch(/Ritmo \(mediana\) 1,0 h desde las 16:34 \(inicio del registro\)/);
    expect(t).toMatch(/Hueco máximo 5,1 h 4 publicaciones desde las 16:34/);
    expect(t).not.toMatch(/últimos 7 días|en 24 h/);
    expect(t).toMatch(/con su peor hueco, pero solo desde las 16:34, cuando empezó este registro de publicaciones: lo anterior no consta\./);
    // la tira: tramo rayado antes del inicio del registro, con su texto, su leyenda y su descripción accesible
    expect(h).toMatch(/<g data-unrecorded="">/);
    expect(h).toMatch(/<pattern id="sin-registro-[A-Za-z0-9_-]+"/);
    expect(h).toMatch(/fill="url\(#sin-registro-[A-Za-z0-9_-]+\)"/);
    expect(h).toMatch(/>sin registro<\/text>/);
    expect(t).toMatch(/Sin registro \(antes de las 16:34\)/);
    expect(aria(h)).toBe('Sin registro antes del 3 dic 2026, 16:34. Desde entonces, 4 publicaciones hasta ahora; mediana cada 1,0 h; hueco máximo 5,1 h.');
    // el tramo empieza en el borde izquierdo de la tira y acaba en el inicio del registro (antes de la primera publicación)
    const band = /<rect x="([\d.]+)" y="8" width="([\d.]+)" height="24" fill="url/.exec(h)!;
    const firstBuild = Math.min(...[...h.matchAll(/<line x1="([\d.]+)" x2="[\d.]+" y1="12" y2="32"/g)].map((m) => Number(m[1])));
    expect(Number(band[1])).toBe(6);
    expect(Number(band[1]) + Number(band[2])).toBeCloseTo(firstBuild, 0);
  });

  it('archivo anterior a recordedSince (normalizado): el registro empieza en la publicación más antigua', () => {
    const f = normalizeDataFile('learning.json', JSON.parse(JSON.stringify(mockLearningFile(new Date(NOW))))) as LearningFile;
    const raw = { ...f.updates, ...SHORT } as Partial<LearningUpdates>;
    delete raw.recordedSince;
    const g = normalizeDataFile('learning.json', { ...f, updates: raw }) as LearningFile;
    expect(g.updates.recordedSince).toBe('2026-12-03T15:34:31.703Z');
    expect(text(html(createElement(P.CadenceStrip, { updates: g.updates, now: NOW })))).toMatch(/4 publicaciones desde las 16:34/);
  });

  it('7 días o más de registro: los textos de siempre y sin tramo «sin registro»', () => {
    const now = Date.parse('2026-12-03T16:10:00Z');
    const h = html(createElement(P.CadenceStrip, { updates: fullUpdates(now), now }));
    const t = text(h);
    expect(t).toMatch(/Ritmo \(mediana\) 4,0 h últimos 7 días/);
    expect(t).toMatch(/Hueco máximo 4,0 h 6 publicaciones en 24 h/);
    expect(t).toMatch(/aquí se ve el ritmo real, con su peor hueco\.$/);
    expect(h).not.toMatch(/sin-registro|data-unrecorded|Sin registro/);
    expect(aria(h)).toMatch(/^42 publicaciones entre el 26 nov 2026, 21:05 y ahora; mediana cada 4,0 h; hueco máximo 4,0 h\.$/);
  });

  it('registro de entre 1 y 7 días: la mediana lo dice, la tira no tiene tramo sin registro', () => {
    const now = Date.parse('2026-12-03T16:10:00Z');
    const u = fullUpdates(now);
    const short = { ...u, recentBuilds: u.recentBuilds.slice(0, 18), recordedSince: u.recentBuilds[17] };
    const h = html(createElement(P.CadenceStrip, { updates: short, now }));
    const t = text(h);
    expect(t).toMatch(/Ritmo \(mediana\) 4,0 h desde el lun 30 nov, 21:05 \(inicio del registro\)/);
    expect(t).toMatch(/6 publicaciones en 24 h/);
    expect(h).not.toMatch(/data-unrecorded/);
    expect(aria(h)).toMatch(/; desde el inicio del registro \(30 nov 2026, 21:05\), mediana cada 4,0 h; hueco máximo 4,0 h\.$/);
  });

  it('«Publicado» en el estado actual: «(mediana desde las 16:34)» con un registro corto; «(mediana)» con 7 días', () => {
    const f = normalizeDataFile('learning.json', JSON.parse(JSON.stringify(mockLearningFile(new Date(NOW))))) as LearningFile;
    const short = text(html(createElement(P.StatusHero, { file: { ...f, updates: SHORT }, now: NOW })));
    expect(short).toMatch(/Publicado hace 10 min · cada 1,0 h \(mediana desde las 16:34\)/);
    const full = text(html(createElement(P.StatusHero, { file: { ...f, updates: fullUpdates(NOW) }, now: NOW })));
    expect(full).toMatch(/Publicado hace 5 min · cada 4,0 h \(mediana\) /);
  });
});
