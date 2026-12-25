/**
 * Plano de sustento: la lámina con sus mediciones dibujadas encima y, debajo, la leyenda con lo medido en ella por
 * partida. Es la imagen que acompaña a la hoja de metrados para que cualquiera pueda comprobar qué se midió y dónde.
 */
import { buildRow } from '../core/metrado';
import type { Partida, Project, Sheet } from '../core/model';
import { formatNumber, ratioFromMPerUnit, roundTo } from '../core/units';
import { drawOverlay, type OverlayColors } from '../viewer/overlay';
import type { SheetRuntime } from './plans';

/** Lado mayor de la imagen y tope de píxeles (los navegadores no admiten lienzos arbitrariamente grandes). */
const MAX_SIDE = 5200;
const MAX_PIXELS = 22_000_000;
/** Tamaño de las mediciones y de la leyenda respecto de un píxel: crece con la imagen, que se mira ampliada o impresa. */
const uiScale = (width: number): number => Math.max(2, Math.min(4, width / 1700));

const PAPER: OverlayColors = { panel: '#ffffff', ink: '#0f172a', ink2: '#475569', accent: '#1d4ed8', danger: '#dc2626', line: '#94a3b8' };

interface LegendRow {
  partida: Partida;
  count: number;
  total: number;
  incomplete: boolean;
}

/** Lo medido en una lámina, por partida (en el orden de la lista de partidas). */
export function sheetLegend(project: Project, sheet: Sheet): LegendRow[] {
  const d = project.settings.decimals;
  const rows: LegendRow[] = [];
  for (const partida of project.partidas) {
    let total = 0;
    let count = 0;
    let incomplete = false;
    for (const m of project.measurements) {
      if (m.partidaId !== partida.id || m.sheetId !== sheet.id) continue;
      const row = buildRow(m, partida, sheet, d);
      count++;
      if (row.parcial === null) incomplete = true;
      else total += row.parcial;
    }
    if (count) rows.push({ partida, count, total: roundTo(total, d), incomplete });
  }
  return rows;
}

function scaleLabel(sheet: Sheet): string {
  const sc = sheet.scales.find((x) => x.id === sheet.activeScaleId);
  if (!sc) return 'sin escala';
  if (sheet.kind === 'pdf') {
    const n = ratioFromMPerUnit(sc.mPerUnit);
    return `escala 1:${formatNumber(n, Math.abs(n - Math.round(n)) < 0.005 ? 0 : 2)}`;
  }
  return sc.name;
}

function fit(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(`${s}…`).width > max) s = s.slice(0, -1);
  return `${s}…`;
}

/** Dibuja la lámina completa con sus mediciones y la leyenda. Devuelve la imagen PNG. */
export async function renderMarkedSheet(project: Project, sheet: Sheet, rt: SheetRuntime): Promise<Blob> {
  const scale = Math.min(MAX_SIDE / Math.max(sheet.w, sheet.h), Math.sqrt(MAX_PIXELS / (sheet.w * sheet.h)));
  const plan = await rt.render({ x: 0, y: 0, w: sheet.w, h: sheet.h }, scale, new Set(sheet.hiddenLayers ?? [])).promise;
  if (!plan) throw new Error('No se pudo dibujar la lámina.');
  const W = plan.width;
  const H = plan.height;
  const UI = uiScale(W);

  const over = document.createElement('canvas');
  over.width = W;
  over.height = H;
  const octx = over.getContext('2d');
  if (!octx) throw new Error('El navegador no pudo crear la imagen.');
  drawOverlay(octx, {
    view: { zoom: scale / UI, ox: 0, oy: 0 },
    dpr: UI,
    cssW: W / UI,
    cssH: H / UI,
    sheet,
    measurements: project.measurements,
    partidas: new Map(project.partidas.map((p) => [p.id, p])),
    selection: new Set(),
    hoverId: null,
    showLabels: true,
    decimals: project.settings.decimals,
    unitName: sheet.kind === 'pdf' ? 'pt' : sheet.kind === 'image' ? 'px' : 'u',
    colors: PAPER,
    draft: null,
    snap: null,
    activeVertex: null,
    pick: null,
    region: null,
    typed: null,
    cursorScreen: null,
    marks: [],
  });

  const legend = sheetLegend(project, sheet);
  const u = UI;
  const pad = 22 * u;
  const rowH = 22 * u;
  const cols = legend.length > 6 && W > 1400 * u ? 2 : 1;
  const perCol = Math.ceil(legend.length / cols);
  const legendH = pad + 30 * u + (legend.length ? perCol * rowH + 10 * u : rowH) + pad;

  const out = document.createElement('canvas');
  out.width = W;
  out.height = H + legendH;
  const ctx = out.getContext('2d');
  if (!ctx) throw new Error('El navegador no pudo crear la imagen.');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(plan, 0, 0);
  ctx.drawImage(over, 0, 0);

  // Leyenda
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, H, W, legendH);
  ctx.fillStyle = '#cbd5e1';
  ctx.fillRect(0, H, W, u);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = PAPER.ink;
  ctx.font = `700 ${15 * u}px "Sofia Sans", system-ui, sans-serif`;
  const date = new Date().toLocaleDateString('es-PE', { year: 'numeric', month: 'short', day: 'numeric' });
  ctx.fillText(fit(ctx, `${project.name} · ${sheet.name}`, W - 2 * pad - 360 * u), pad, H + pad + 8 * u);
  ctx.font = `500 ${12 * u}px "Sofia Sans", system-ui, sans-serif`;
  ctx.fillStyle = PAPER.ink2;
  ctx.textAlign = 'right';
  ctx.fillText(`Metrado sobre el plano · ${scaleLabel(sheet)} · ${date}`, W - pad, H + pad + 8 * u);
  ctx.textAlign = 'left';
  const top = H + pad + 30 * u;
  if (!legend.length) {
    ctx.fillText('Esta lámina todavía no tiene mediciones.', pad, top + rowH / 2);
  }
  const colW = (W - 2 * pad - (cols - 1) * 40 * u) / cols;
  const d = project.settings.decimals;
  legend.forEach((r, i) => {
    const col = Math.floor(i / perCol);
    const x = pad + col * (colW + 40 * u);
    const y = top + (i % perCol) * rowH + rowH / 2;
    ctx.fillStyle = r.partida.color;
    ctx.fillRect(x, y - 6 * u, 12 * u, 12 * u);
    ctx.font = `700 ${12.5 * u}px "Sofia Sans", system-ui, sans-serif`;
    ctx.fillStyle = PAPER.ink;
    ctx.textAlign = 'right';
    const total = `${formatNumber(r.total, d)} ${r.partida.unit}${r.incomplete ? ' (incompleto)' : ''}`;
    ctx.fillText(total, x + colW, y);
    const totalW = ctx.measureText(total).width;
    ctx.textAlign = 'left';
    ctx.font = `500 ${12.5 * u}px "Sofia Sans", system-ui, sans-serif`;
    ctx.fillText(fit(ctx, `${r.partida.code}  ${r.partida.name}  ·  ${r.count} ${r.count === 1 ? 'medición' : 'mediciones'}`, colW - totalW - 40 * u), x + 20 * u, y);
  });

  return new Promise<Blob>((resolve, reject) => out.toBlob((b) => (b ? resolve(b) : reject(new Error('El navegador no pudo crear la imagen (lámina demasiado grande).'))), 'image/png'));
}
