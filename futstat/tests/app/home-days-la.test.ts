/**
 * Portada en America/Los_Angeles (UTC−8): el día de los datos es el de Madrid (pipeline), y los nombres de los días son
 * los del usuario. Antes, homeDays tomaba el día de generatedAt EN LA ZONA DEL USUARIO: a las 00:10 de Los Ángeles con
 * un build de hace 30 min (ya del vie 4 en Madrid) decía «jueves, 3 de diciembre», llamaba «Ayer» a los partidos de hoy
 * y avisaba de que los datos «todavía no se han actualizado para el nuevo día».
 */
const PREV_TZ = process.env.TZ;
process.env.TZ = 'America/Los_Angeles';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOME_TIMEZONE as PIPELINE_HOME_TIMEZONE } from '../../pipeline/config';
import { HOME_TIMEZONE, homeDayKey, homeDays, rebaseHeadline, staleDayNote } from '../../src/app/lib/staleness';
import { SHIPPED_GEN, TODAY_KICKOFFS, TOMORROW_KICKOFFS, agendaTabs, dailyEyebrow, homeFixture, loadHome, renderHome, text, type HomeHarness } from './home-days-shared';

afterAll(() => {
  if (PREV_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = PREV_TZ;
});

const kick = { today: TODAY_KICKOFFS, tomorrow: TOMORROW_KICKOFFS };

describe('homeDays en Los Ángeles', () => {
  it('la zona de los días de la portada es la del pipeline', () => {
    expect(HOME_TIMEZONE).toBe(PIPELINE_HOME_TIMEZONE);
    expect(homeDayKey('2026-12-04T07:40:00Z')).toBe('2026-12-04'); // 08:40 en Madrid, 23:40 del 3 en Los Ángeles
    expect(new Date('2026-12-04T07:40:00Z').getDate()).toBe(3); // el proceso sí está en Los Ángeles
  });

  it('a las 00:10 con un build de hace 30 min (ya del vie 4 en Madrid): «Hoy / Mañana», vie 4 y sin aviso', () => {
    const gen = '2026-12-04T07:40:00Z';
    const now = '2026-12-04T08:10:00Z';
    for (const d of [homeDays(gen, now, '2026-12-04T07:38:00Z', kick), homeDays(gen, now)]) {
      expect(d.stale).toBe(false);
      expect(d.note).toBeUndefined();
      expect(d.today).toEqual({ title: 'Hoy', inline: 'hoy' });
      expect(d.tomorrow).toEqual({ title: 'Mañana', inline: 'mañana' });
      expect(d.day.getDate()).toBe(4);
    }
    expect(staleDayNote(gen, now, '2026-12-04T07:38:00Z')).toBeUndefined();
    expect(rebaseHeadline('Hoy se disputan 15 partidos.', homeDays(gen, now, undefined, kick))).toBe('Hoy se disputan 15 partidos.');
  });

  it('archivo portátil al día siguiente (15:34 del vie 4): sus partidos se juegan hoy aquí → «Hoy», sin aviso', () => {
    const d = homeDays(SHIPPED_GEN, '2026-12-04T23:34:00Z', SHIPPED_GEN, kick);
    expect(d.today.title).toBe('Hoy');
    expect(d.tomorrow.title).toBe('Mañana');
    expect(d.note).toBeUndefined();
  });

  it('por la tarde (16:00 del jue 3) con el build del vie 4 de Madrid: esos partidos son «Mañana», sin aviso', () => {
    const d = homeDays(SHIPPED_GEN, '2026-12-04T00:00:00Z', SHIPPED_GEN, kick);
    expect(d.stale).toBe(true);
    expect(d.today).toEqual({ title: 'Mañana', inline: 'mañana' });
    expect(d.tomorrow).toEqual({ title: 'Sáb 5 dic', inline: 'el sáb 5 dic' });
    expect(d.note).toBeUndefined();
    expect(rebaseHeadline('Hoy se disputan 15 partidos.', d)).toBe('El vie 4 dic se disputan 15 partidos.');
  });

  it('con datos de un día ya pasado y el día nuevo empezado en Madrid: «Ayer / Hoy» y aviso', () => {
    const d = homeDays(SHIPPED_GEN, '2026-12-05T09:00:00Z', SHIPPED_GEN, kick); // 01:00 del sáb 5 aquí, 10:00 en Madrid
    expect(d.stale).toBe(true);
    expect(d.today.title).toBe('Ayer');
    expect(d.tomorrow.title).toBe('Hoy');
    expect(d.note).toBe('Datos del vie 4 dic: sin conexión o sin actualizar desde hace 1 día. Los estados y marcadores son los de entonces.');
  });
});

let h: HomeHarness;
beforeAll(async () => {
  h = await loadHome();
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  h.invalidateJson();
});

describe('portada en Los Ángeles', () => {
  it('00:10 con el build de hace 30 min: «Viernes, 4 de diciembre», «hoy / mañana», sin aviso ni «Ayer»', async () => {
    const raw = await renderHome(h, '2026-12-04T08:10:00Z', homeFixture('2026-12-04T07:40:00Z'));
    const out = text(raw);
    expect(out).toContain('Viernes, 4 de diciembre');
    expect(out).not.toContain('Jueves, 3 de diciembre');
    expect(out).not.toContain('Datos del');
    expect(out).not.toContain('todavía no se han actualizado');
    expect(out).toContain('15 partidos hoy y 5 partidos mañana');
    expect(out).toContain('Hoy se disputan 15 partidos');
    expect(agendaTabs(raw)).toEqual(['Hoy 15', 'Mañana 5']);
    expect(out).toContain('12:00'); // Alavés–Espanyol (21:00 en Madrid), hoy aquí
  });

  it('«Pronósticos del día» del vie 4 de Madrid: «Hoy · vie 4 dic», como la agenda', async () => {
    const raw = await renderHome(h, '2026-12-04T08:10:00Z', homeFixture('2026-12-04T07:40:00Z', undefined, undefined, true));
    expect(dailyEyebrow(raw)).toContain('Hoy · vie 4 dic');
  });

  it('archivo portátil abierto a las 15:34 del día siguiente: «Hoy», nunca «Ayer» para los partidos de hoy', async () => {
    const raw = await renderHome(h, '2026-12-04T23:34:00Z', homeFixture(SHIPPED_GEN));
    const out = text(raw);
    expect(out).toContain('Viernes, 4 de diciembre');
    expect(agendaTabs(raw)).toEqual(['Hoy 15', 'Mañana 5']);
    expect(out).not.toContain('Datos del');
  });
});
