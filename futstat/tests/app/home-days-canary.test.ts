/**
 * Portada en Atlantic/Canary (Canarias, UTC+0 en invierno: una hora menos que Madrid). Antes, a las 00:15 de Canarias
 * con el build de las 00:10 de Madrid (ya del vie 4), la portada decía «jueves, 3 de diciembre», «15 partidos ayer y 68
 * hoy» y «todavía no se han actualizado para el nuevo día», mientras «Pronósticos del día» decía «Hoy · vie 4 dic».
 */
const PREV_TZ = process.env.TZ;
process.env.TZ = 'Atlantic/Canary';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { homeDays, staleDayNote } from '../../src/app/lib/staleness';
import { SHIPPED_GEN, TODAY_KICKOFFS, TOMORROW_KICKOFFS, agendaTabs, homeFixture, loadHome, renderHome, text, type HomeHarness } from './home-days-shared';

afterAll(() => {
  if (PREV_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = PREV_TZ;
});

const kick = { today: TODAY_KICKOFFS, tomorrow: TOMORROW_KICKOFFS };
/** Partidos del jue 3 en Madrid (para un build de antes de la medianoche de Madrid). */
const THU = ['2026-12-03T17:30:00Z', '2026-12-03T19:45:00Z', '2026-12-03T20:00:00Z'];

describe('homeDays en Canarias', () => {
  it('00:15 con el build de las 00:10 de Madrid: «Hoy / Mañana», vie 4 y sin aviso', () => {
    const d = homeDays(SHIPPED_GEN, '2026-12-04T00:15:00Z', SHIPPED_GEN, kick);
    expect(d.stale).toBe(false);
    expect(d.note).toBeUndefined();
    expect(d.today.title).toBe('Hoy');
    expect(d.tomorrow.title).toBe('Mañana');
    expect(d.day.getDate()).toBe(4);
    expect(staleDayNote(SHIPPED_GEN, '2026-12-04T00:15:00Z', SHIPPED_GEN)).toBeUndefined();
  });

  it('23:30 del jue 3 con ese mismo build: sus partidos son de mañana aquí → «Mañana», sin aviso', () => {
    const d = homeDays(SHIPPED_GEN, '2026-12-03T23:30:00Z', SHIPPED_GEN, kick);
    expect(d.today.title).toBe('Mañana');
    expect(d.note).toBeUndefined();
  });

  it('el aviso sí sale cuando en Madrid ya es el día nuevo y el build no lo tiene', () => {
    // build de las 23:50 del jue 3 en Madrid, visto a las 00:15 del vie 4 aquí (01:15 en Madrid)
    const d = homeDays('2026-12-03T22:50:00Z', '2026-12-04T00:15:00Z', '2026-12-03T22:48:00Z', { today: THU, tomorrow: TODAY_KICKOFFS });
    expect(d.today.title).toBe('Ayer');
    expect(d.tomorrow.title).toBe('Hoy');
    expect(d.note).toBe('Datos del jue 3 dic (hace 1 h): todavía no se han actualizado para el nuevo día. Los estados y marcadores son los de entonces.');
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

describe('portada en Canarias', () => {
  it('archivo portátil a las 00:15: «Viernes, 4 de diciembre», «15 partidos hoy», pestañas «Hoy / Mañana», sin aviso', async () => {
    const raw = await renderHome(h, '2026-12-04T00:15:00Z', homeFixture(SHIPPED_GEN));
    const out = text(raw);
    expect(out).toContain('Viernes, 4 de diciembre');
    expect(out).not.toContain('Jueves, 3 de diciembre');
    expect(out).toContain('15 partidos hoy y 5 partidos mañana');
    expect(out).not.toContain('todavía no se han actualizado');
    expect(out).not.toContain('Datos del');
    expect(agendaTabs(raw)).toEqual(['Hoy 15', 'Mañana 5']);
    expect(out).toContain('20:00'); // Alavés–Espanyol, esta noche aquí
  });
});
