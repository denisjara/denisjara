/**
 * Prueba en navegador: recorre la app compilada (dist/) con Chrome y comprueba, con el plano de ejemplo de medidas
 * conocidas, lo que los tests unitarios no ven: que el enganche coloca los puntos donde debe con clics imprecisos,
 * que las herramientas, deshacer, la hoja de metrados, el Excel y el guardado funcionan de principio a fin.
 *
 *   npm run build && npm run test:e2e
 *
 * Navegador: el de CHROME_PATH si está definido; si no, el Chromium de Playwright; si no, el Chrome del sistema.
 * El visor publica su estado en data-view (zoom y desplazamiento), data-hud (lectura junto al cursor) y data-snap.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 4174;
const URL = `http://127.0.0.1:${PORT}/`;

// Plano de ejemplo: vivienda de 10 × 8 m en A3 a 1:50 (ver src/io/sample.ts). Metros de obra → puntos de la lámina.
const MM = 72 / 25.4;
const PT_PER_M = 20 * MM;
const PAGE_H = Math.round(297 * MM * 1e4) / 1e4;
const S = (x, y) => [75 * MM + x * PT_PER_M, PAGE_H - (78 * MM + y * PT_PER_M)];

const results = [];
const check = (name, got, want) => {
  const ok = String(got) === String(want);
  results.push(ok);
  console.log(`${ok ? '  ok ' : 'FALLA'} ${name}: ${got}${ok ? '' : `  (esperado: ${want})`}`);
};

async function waitForServer() {
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(URL)).ok) return;
    } catch {
      /* todavía arrancando */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('El servidor de vista previa no arrancó. ¿Falta «npm run build»?');
}

async function launchBrowser() {
  const tries = [process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : null, {}, { channel: 'chrome' }].filter(Boolean);
  let last;
  for (const opts of tries) {
    try {
      return await chromium.launch({ ...opts, args: ['--no-sandbox'] });
    } catch (e) {
      last = e;
    }
  }
  throw new Error(`No hay un Chrome que lanzar (define CHROME_PATH): ${last?.message?.split('\n')[0] ?? ''}`);
}

async function main() {
  const server = spawn(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview'], { cwd: ROOT, stdio: 'ignore' });
  const downloads = mkdtempSync(join(tmpdir(), 'metrado-e2e-'));
  let browser;
  try {
    await waitForServer();
    browser = await launchBrowser();
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true })).newPage();
    const errors = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(e.message));

    const ready = async () => {
      await page.waitForSelector('[aria-label="Herramientas"]', { timeout: 30000 });
      await page.waitForFunction(() => !document.querySelector('[role="status"]'), null, { timeout: 60000 });
      await page.waitForTimeout(400);
    };
    const host = page.locator('.touch-none');
    const view = async () => {
      const [zoom, ox, oy] = ((await host.getAttribute('data-view')) ?? '').split(' ').map(Number);
      return { zoom, ox, oy, box: await host.boundingBox() };
    };
    const toPage = async (x, y) => {
      await page.waitForTimeout(170);
      const v = await view();
      return { x: v.box.x + x * v.zoom + v.ox, y: v.box.y + y * v.zoom + v.oy };
    };
    /** Deja el punto de la lámina en el centro del visor con el zoom dado (píxeles por punto). */
    const centerOn = async (x, y, zoom) => {
      for (let i = 0; i < 14; i++) {
        const v = await view();
        const cx = v.box.x + v.box.width / 2;
        const cy = v.box.y + v.box.height / 2;
        const p = { x: v.box.x + x * v.zoom + v.ox, y: v.box.y + y * v.zoom + v.oy };
        if (Math.abs(p.x - cx) > 2 || Math.abs(p.y - cy) > 2) {
          await page.mouse.move(cx, cy);
          await page.mouse.down({ button: 'middle' });
          await page.mouse.move(cx + (cx - p.x) / 2, cy + (cy - p.y) / 2, { steps: 2 });
          await page.mouse.move(cx + (cx - p.x), cy + (cy - p.y), { steps: 2 });
          await page.mouse.up({ button: 'middle' });
        } else {
          const k = zoom / v.zoom;
          if (k < 1.04 && k > 0.96) break;
          await page.mouse.move(cx, cy);
          await page.mouse.wheel(0, -Math.log(Math.max(0.45, Math.min(2.4, k))) / 0.0018);
        }
        await page.waitForTimeout(180);
      }
      await page.waitForTimeout(300);
    };
    const click = async (x, y, dx = 0, dy = 0) => {
      const p = await toPage(x, y);
      await page.mouse.move(p.x + dx, p.y + dy);
      await page.waitForTimeout(70);
      await page.mouse.click(p.x + dx, p.y + dy);
      await page.waitForTimeout(90);
    };
    const hover = async (x, y, dx = 0, dy = 0) => {
      const p = await toPage(x, y);
      await page.mouse.move(p.x + dx, p.y + dy);
      await page.waitForTimeout(250);
    };
    const totals = async () => (await page.locator('aside ul > li > div > button .num.shrink-0 .font-bold').allInnerTexts()).join(' / ');
    const hud = () => host.getAttribute('data-hud');
    const snap = () => host.getAttribute('data-snap');
    const partida = async (name) => {
      await page.locator('aside').getByRole('button', { name: new RegExp(name) }).first().click();
      await page.waitForTimeout(150);
      await page.getByRole('button', { name: 'Medir en el plano' }).click();
      await page.waitForTimeout(200);
    };

    await page.goto(URL);
    await ready();
    check('plano de ejemplo ya medido', await totals(), '15.36 / 23.04 / 5.00 / 5.00');

    // Zoom con la rueda: el punto de la lámina que está bajo el cursor no se mueve.
    const mouse = { x: 500, y: 460 };
    await page.mouse.move(mouse.x, mouse.y);
    await page.waitForTimeout(300);
    const under = async () => {
      const v = await view();
      return [(mouse.x - v.box.x - v.ox) / v.zoom, (mouse.y - v.box.y - v.oy) / v.zoom, v.zoom];
    };
    const u0 = await under();
    for (let i = 0; i < 4; i++) {
      await page.mouse.wheel(0, -300);
      await page.waitForTimeout(150);
    }
    await page.waitForTimeout(300);
    const u1 = await under();
    check('zoom anclado al cursor (deriva en píxeles)', (Math.hypot(u1[0] - u0[0], u1[1] - u0[1]) * u1[2]).toFixed(3), '0.000');
    await page.keyboard.press('f');

    // Área del baño (2.00 × 3.20 m) con cada clic a 3 px de la esquina: el enganche la deja exacta.
    await partida('Piso de cerámico');
    await centerOn(...S(4.9, 6.15), 2.6);
    for (const [x, y, dx, dy] of [
      [3.9, 4.55, 3, -3],
      [5.9, 4.55, -3, -3],
      [5.9, 7.75, -3, 3],
      [3.9, 7.75, 3, 3],
    ]) await click(...S(x, y), dx, dy);
    await hover(...S(4.5, 6));
    await page.keyboard.press('Enter');
    await page.waitForTimeout(250);
    check('área del baño con clics imprecisos', (await totals()).split(' / ')[1], '29.44');

    // Longitud: la fachada de 10 m × alto 2.40 y un tramo de longitud tecleada.
    await partida('Muro de ladrillo');
    await page.keyboard.press('f');
    await page.waitForTimeout(300);
    await centerOn(...S(5, 0.6), 1.5);
    await click(...S(0, 0), 3, -3);
    await hover(...S(10, 0), -3, -3);
    check('lectura junto al cursor', await hud(), 'Tramo 10.000 m · 0.0°');
    await click(...S(10, 0), -3, -3);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(250);
    check('muro de 10 m × 2.40', (await totals()).split(' / ')[0], '39.36');
    await click(...S(0, 0), 3, -3);
    await hover(...S(4, 1.2));
    await page.keyboard.down('Shift');
    await hover(...S(4, 1.2), 1, 1);
    const ortho = await hud();
    await page.keyboard.up('Shift');
    check('Mayús deja el tramo horizontal o vertical', /· (0|90)\.0°$/.test(ortho ?? ''), 'true');
    await page.keyboard.type('3.5');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(250);
    check('tramo de 3.5 m tecleado', (await totals()).split(' / ')[0], '47.76');

    // Conteo, deshacer y rehacer.
    await partida('Puertas');
    for (const [x, y] of [
      [1, 2],
      [2, 2],
      [3, 2],
    ]) await click(...S(x, y));
    await page.keyboard.press('Enter');
    await page.waitForTimeout(200);
    check('conteo de 3 puntos', (await totals()).split(' / ')[2], '8.00');
    for (let i = 0; i < 3; i++) await page.keyboard.press('Control+z');
    await page.waitForTimeout(200);
    check('deshacer × 3', (await totals()).split(' / ')[2], '5.00');
    for (let i = 0; i < 3; i++) await page.keyboard.press('Control+y');
    await page.waitForTimeout(200);
    check('rehacer × 3', (await totals()).split(' / ')[2], '8.00');

    // Regla en diagonal sobre la planta de 10 × 8 m.
    await page.keyboard.press('f');
    await page.keyboard.press('m');
    await page.waitForTimeout(300);
    await centerOn(...S(5, 4), 1.35);
    await click(...S(0, 0), 2, -2);
    await hover(...S(10, 8), -2, 2);
    check('regla en diagonal', await hud(), '12.806 m | Δx 10.000 m · Δy 8.000 m | 38.7°');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');

    // Tab: entre la esquina exterior de la casa y la interior del ambiente (a 35 cm), con el cursor en medio.
    await page.keyboard.press('m');
    await centerOn(...S(0.125, 0.125), 0.8);
    await hover(...S(0.125, 0.125), 1, 0);
    const first = await snap();
    await page.keyboard.press('Tab');
    await page.waitForTimeout(150);
    check('Tab pasa a otro punto de enganche', first !== (await snap()) && /\/[2-9]$/.test(first ?? ''), 'true');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.keyboard.press('f');

    // Área automática: vista previa con la cifra antes de medir.
    await page.locator('aside').getByRole('button', { name: /Piso de cerámico/ }).first().click();
    await page.keyboard.press('b');
    await page.waitForTimeout(300);
    await hover(...S(3.0, 6.6));
    await page.waitForTimeout(350);
    const area = parseFloat((await hud()) ?? '');
    check('área automática: dormitorio 1 sin la cama ni el barrido de la puerta', area > 7 && area < 11.2, 'true');
    await page.keyboard.press('Escape');
    await page.keyboard.press('v');

    // Hoja de metrados: el alto se aplica mientras se teclea; Excel con fórmulas.
    await page.getByRole('button', { name: /Hoja de metrados/ }).click();
    await page.waitForTimeout(300);
    await page.getByLabel('alto', { exact: true }).first().fill('2,60');
    await page.waitForTimeout(250);
    check('alto 2,60 aplicado al teclear (3.20 × 2.60)', (await page.locator('section[aria-label="Hoja de metrados"] tr').nth(2).innerText()).includes('8.32'), 'true');
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Excel' }).click()]);
    const xlsx = join(downloads, 'metrados.xlsx');
    await download.saveAs(xlsx);
    const bytes = readFileSync(xlsx);
    check('Excel descargado (archivo ZIP con su nombre)', `${download.suggestedFilename()} ${bytes.subarray(0, 2).toString('latin1')} ${bytes.length > 3000}`, 'Metrados-Vivienda-de-ejemplo.xlsx PK true');
    await page.getByRole('button', { name: 'Cerrar la hoja de metrados' }).click();

    // El proyecto se guarda solo: tras recargar sigue igual.
    const before = await totals();
    await page.waitForTimeout(1300);
    await page.reload();
    await ready();
    check('tras recargar se conserva el proyecto', await totals(), before);
    check('sin errores en la consola', errors.length ? errors.slice(0, 3).join(' · ') : 'ninguno', 'ninguno');
  } finally {
    await browser?.close().catch(() => undefined);
    server.kill();
    rmSync(downloads, { recursive: true, force: true });
  }
  const failed = results.filter((ok) => !ok).length;
  console.log(failed ? `\n${failed} de ${results.length} comprobaciones fallan.` : `\nLas ${results.length} comprobaciones pasan.`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(`FALLA la prueba en navegador: ${e?.message?.split('\n')[0] ?? e}`);
  process.exit(1);
});
