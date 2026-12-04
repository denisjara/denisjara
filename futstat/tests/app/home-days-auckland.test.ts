/**
 * Portada en Pacific/Auckland (UTC+13 en diciembre): el día de Madrid de los datos se juega aquí sobre todo al día
 * siguiente (las 21:00 del vie 4 en Madrid son las 09:00 del sáb 5). Antes, a las 00:10 del sáb 5 con un build de hace
 * 30 min la portada llamaba «Ayer» a esos partidos (Alavés–Espanyol a las 09:00 de hoy) y avisaba de datos sin actualizar.
 */
const PREV_TZ = process.env.TZ;
process.env.TZ = 'Pacific/Auckland';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { homeDays } from '../../src/app/lib/staleness';
import { SHIPPED_GEN, TODAY_KICKOFFS, TOMORROW_KICKOFFS, agendaTabs, dailyEyebrow, homeFixture, loadHome, renderHome, text, type HomeHarness } from './home-days-shared';

afterAll(() => {
  if (PREV_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = PREV_TZ;
});

const kick = { today: TODAY_KICKOFFS, tomorrow: TOMORROW_KICKOFFS };

describe('homeDays en Auckland', () => {
  it('00:10 del sáb 5 con un build de hace 30 min (11:40 del vie 4 en Madrid): «Hoy / Mañana», sin aviso', () => {
    const gen = '2026-12-04T10:40:00Z';
    const now = '2026-12-04T11:10:00Z';
    for (const d of [homeDays(gen, now, gen, kick), homeDays(gen, now)]) {
      expect(d.stale).toBe(false);
      expect(d.note).toBeUndefined();
      expect(d.today.title).toBe('Hoy');
      expect(d.tomorrow.title).toBe('Mañana');
      expect(d.day.getDate()).toBe(5);
    }
  });

  it('archivo portátil un día después (12:10 del sáb 5): esos partidos se jugaron esta mañana aquí → «Hoy»', () => {
    const d = homeDays(SHIPPED_GEN, '2026-12-04T23:10:47Z', SHIPPED_GEN, kick);
    expect(d.today.title).toBe('Hoy');
    expect(d.tomorrow.title).toBe('Mañana');
    expect(d.note).toBeUndefined();
  });

  it('dos días después: «Ayer / Hoy» y aviso con el día de esos partidos aquí', () => {
    const d = homeDays(SHIPPED_GEN, '2026-12-05T11:30:00Z', SHIPPED_GEN, kick); // 00:30 del dom 6 aquí
    expect(d.today.title).toBe('Ayer');
    expect(d.tomorrow.title).toBe('Hoy');
    expect(d.note).toMatch(/^Datos del sáb 5 dic: sin conexión o sin actualizar desde hace 2 días\./); // 36 h después del build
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

describe('portada en Auckland', () => {
  it('00:10 del sáb 5: «Sábado, 5 de diciembre», «hoy / mañana», Alavés–Espanyol a las 09:00 en «Hoy»', async () => {
    const raw = await renderHome(h, '2026-12-04T11:10:00Z', homeFixture('2026-12-04T10:40:00Z'));
    const out = text(raw);
    expect(out).toContain('Sábado, 5 de diciembre');
    expect(out).toContain('15 partidos hoy y 5 partidos mañana');
    expect(out).not.toContain('Datos del');
    expect(agendaTabs(raw)).toEqual(['Hoy 15', 'Mañana 5']);
    expect(out).toContain('09:00');
  });

  it('«Pronósticos del día» del vie 4 de Madrid: «Hoy · sáb 5 dic», como la agenda (antes «Ayer»)', async () => {
    const raw = await renderHome(h, '2026-12-04T11:10:00Z', homeFixture('2026-12-04T10:40:00Z', undefined, undefined, true));
    expect(dailyEyebrow(raw)).toContain('Hoy · sáb 5 dic');
    expect(dailyEyebrow(raw)).not.toContain('Ayer');
  });
});
