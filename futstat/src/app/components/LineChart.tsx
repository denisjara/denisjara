import { useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useElementWidth } from '../lib/hooks';
import { dayMonth, num, shortDate } from '../lib/format';
import { MAX_TICKS, niceTicks } from '../lib/ticks';
import { cx } from './Card';

export interface LinePoint {
  /** número o fecha ISO */
  x: number | string;
  y: number;
  /**
   * punto poco fiable (muestra pequeña, periodo sin terminar): marcador hueco, fuera de la línea y sin contar para la
   * escala Y automática (si se sale, se dibuja en el borde; el tooltip da su valor real)
   */
  faint?: boolean;
}

export interface LineSeries {
  id: string;
  label: string;
  points: LinePoint[];
  /** color CSS; por defecto la paleta de series (acento, local, visitante, tinta) */
  color?: string;
}

export interface LineChartProps {
  series: LineSeries[];
  /** alto del área de trazado (los ejes se suman aparte) */
  height?: number;
  yFormat?: (v: number) => string;
  /** formato del eje X (por defecto fecha corta si x es fecha) */
  xFormat?: (x: number) => string;
  yDomain?: [number, number];
  /**
   * alto mínimo del eje Y automático, en unidades de los datos: si los datos (y las líneas de referencia) ocupan menos,
   * el eje se abre alrededor de su centro. Así una diferencia por debajo de lo que importa (0,0008 de RPS) no llena todo
   * el alto del gráfico como si fuera grande. Sin efecto con `yDomain`.
   */
  minSpan?: number;
  /**
   * rango posible de la métrica (p. ej. [0, 1] para probabilidades y errores acotados): el eje automático no lo cruza,
   * ni por el relleno ni por la apertura de `minSpan`
   */
  yLimits?: [number, number];
  /** líneas de referencia horizontales (media de liga, 50%...) */
  refLines?: { y: number; label: string }[];
  /** relleno suave bajo la línea (solo con una serie) */
  area?: boolean;
  /** descripción accesible del gráfico */
  ariaLabel: string;
  className?: string;
}

export const SERIES_COLORS = ['rgb(var(--c-accent-text))', 'rgb(var(--c-home))', 'rgb(var(--c-away))', 'rgb(var(--c-ink-2))'];

// ---------------------------------------------------------------------------
// Eje X temporal: marcas en fechas "redondas" (días, semanas, meses), no en índices de datos
// ---------------------------------------------------------------------------
const DAY_MS = 86_400_000;
type TimeStep = { unit: 'day' | 'month'; n: number };
const TIME_STEPS: TimeStep[] = [
  { unit: 'day', n: 1 },
  { unit: 'day', n: 2 },
  { unit: 'day', n: 3 },
  { unit: 'day', n: 7 },
  { unit: 'day', n: 14 },
  { unit: 'month', n: 1 },
  { unit: 'month', n: 2 },
  { unit: 'month', n: 3 },
  { unit: 'month', n: 6 },
  { unit: 'month', n: 12 },
];
const stepMs = (s: TimeStep) => (s.unit === 'day' ? s.n * DAY_MS : s.n * 30.44 * DAY_MS);
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sept', 'oct', 'nov', 'dic'];

/** Marcas temporales entre lo y hi (epoch ms) con como mucho `maxTicks`, alineadas a días/lunes/meses. */
export function timeTicks(lo: number, hi: number, maxTicks: number): { ticks: number[]; step: TimeStep } {
  const span = Math.max(0, hi - lo);
  const step = TIME_STEPS.find((s) => span / stepMs(s) <= Math.max(1, maxTicks)) ?? TIME_STEPS[TIME_STEPS.length - 1];
  const ticks: number[] = [];
  const d = new Date(lo);
  // Fecha fuera del rango representable (Invalid Date): getDay()/getMonth() darían NaN y los bucles no acabarían.
  if (!Number.isFinite(d.getTime()) || !Number.isFinite(hi)) return { ticks, step };
  d.setHours(0, 0, 0, 0);
  if (step.unit === 'day') {
    if (d.getTime() < lo) d.setDate(d.getDate() + 1);
    if (step.n >= 7) for (let g = 0; g < 7 && d.getDay() !== 1; g++) d.setDate(d.getDate() + 1); // semanas: lunes
    for (let guard = 0; d.getTime() <= hi && guard < 400; guard++) {
      ticks.push(d.getTime());
      d.setDate(d.getDate() + step.n);
    }
  } else {
    d.setDate(1);
    if (d.getTime() < lo) d.setMonth(d.getMonth() + 1);
    for (let g = 0; g < 12 && d.getMonth() % step.n !== 0; g++) d.setMonth(d.getMonth() + 1);
    for (let guard = 0; d.getTime() <= hi && guard < 400; guard++) {
      ticks.push(d.getTime());
      d.setMonth(d.getMonth() + step.n);
    }
  }
  return { ticks, step };
}

/** Etiqueta de una marca temporal según el paso: "4 nov" (días/semanas) o "nov" / "jul 2025" (meses). */
function timeTickLabel(t: number, step: TimeStep, multiYear: boolean): string {
  const d = new Date(t);
  if (step.unit === 'day') return dayMonth(d);
  const m = MONTHS[d.getMonth()];
  // año completo para que "jul 2025" no se lea como "25 de julio"
  return multiYear || step.n >= 12 ? `${m} ${d.getFullYear()}` : m;
}

/** Ancho aproximado (px) de una etiqueta del eje a 10,5 px. */
const labelWidth = (s: string) => s.length * 6.2 + 6;

// ---------------------------------------------------------------------------
// Eje Y: marcas que el formato puede distinguir
// ---------------------------------------------------------------------------
/** Siguiente paso «redondo» (1, 2, 5 × 10^n) estrictamente mayor que `step`. */
function nextNiceStep(step: number): number {
  const mag = 10 ** Math.floor(Math.log10(step));
  const norm = Math.round((step / mag) * 1e6) / 1e6;
  return (norm < 2 ? 2 : norm < 5 ? 5 : 10) * mag;
}

/** Etiqueta sin el signo de un cero negativo («-0,000» → «0,000»): t ± ε alrededor de 0 no es un cambio de etiqueta. */
const unsignedZero = (s: string) => s.replace(/^[-−](?=[^1-9]*$)/, '');

/**
 * ¿Marcas legibles con este formato? Dos marcas contiguas nunca con la misma etiqueta y cada marca en un valor que el
 * formato representa tal cual: su etiqueta no cambia al moverla un poco (una marca justo en el límite de redondeo, como
 * 0,2805 con 3 decimales, se leería «0,281» o «0,280» según el lado).
 */
function readableTicks(ticks: readonly number[], fmt: (v: number) => string): boolean {
  const step = ticks.length >= 2 ? Math.abs(ticks[1] - ticks[0]) : Math.abs(ticks[0] ?? 0) || 1;
  const eps = step * 1e-3;
  const labels = ticks.map(fmt);
  for (let i = 0; i < ticks.length; i++) {
    if (i > 0 && labels[i] === labels[i - 1]) return false;
    const l = unsignedZero(labels[i]);
    if (unsignedZero(fmt(ticks[i] - eps)) !== l || unsignedZero(fmt(ticks[i] + eps)) !== l) return false;
  }
  return true;
}

/**
 * Marcas del eje Y para el formato `fmt` (genérico: cualquier formato de etiqueta). Primero las de niceTicks; si con ese
 * paso el formato repetiría etiquetas («0,281 · 0,281 · 0,281» con 3 decimales y paso 0,0002) o las pondría en valores
 * que no puede escribir, se sube a pasos redondos mayores hasta que se distingan. Si en el tramo caben menos de dos marcas
 * de ese paso y el dominio no es fijo, el dominio se amplía a las marcas vecinas (el gráfico gana un poco de aire). Como
 * último recurso se quitan las etiquetas repetidas: nunca hay dos marcas contiguas con la misma etiqueta.
 */
export function yAxisTicks(lo: number, hi: number, fmt: (v: number) => string, opts: { count?: number; fixedDomain?: boolean } = {}): { ticks: number[]; lo: number; hi: number } {
  const base = niceTicks(lo, hi, opts.count ?? 4);
  if (base.length < 2 || readableTicks(base, fmt)) return { ticks: base, lo, hi };
  let step = Math.abs(base[1] - base[0]);
  for (let i = 0; i < 20 && Number.isFinite(step) && step > 0; i++) {
    step = nextNiceStep(step);
    const tol = step * 1e-6;
    const a = Math.ceil((lo - tol) / step);
    const b = Math.floor((hi + tol) / step);
    if (!Number.isFinite(a) || !Number.isFinite(b) || b - a > MAX_TICKS) break;
    const at = (k: number) => Number((k * step).toFixed(10));
    let ticks: number[] = [];
    for (let k = a; k <= b; k++) ticks.push(at(k));
    if (ticks.length < 2) {
      if (opts.fixedDomain) continue;
      // una marca dentro: se añade la vecina del lado con más datos; ninguna (a = b + 1): las dos que rodean el tramo
      ticks = ticks.length === 1 ? (ticks[0] - lo > hi - ticks[0] ? [at(a - 1), ticks[0]] : [ticks[0], at(a + 1)]) : [at(b), at(a)];
    }
    if (readableTicks(ticks, fmt)) return { ticks, lo: Math.min(lo, ticks[0]), hi: Math.max(hi, ticks[ticks.length - 1]) };
  }
  const out: number[] = [];
  for (const t of base) if (!out.length || fmt(out[out.length - 1]) !== fmt(t)) out.push(t);
  return { ticks: out, lo, hi };
}

/**
 * Dominio Y automático dentro de `limits` y con un alto mínimo `minSpan`. Primero el dominio (datos + relleno) se recorta
 * a los límites: el relleno nunca lleva el eje a valores imposibles (acierto por encima del 100 % o por debajo del 0 %).
 * Después, si queda más bajo que `minSpan`, se abre alrededor de su centro desplazándose para no cruzar los límites; si
 * los límites dejan menos hueco que `minSpan`, el dominio es el de los límites. Un dominio que ya cae fuera de los
 * límites (datos imposibles) no se toca.
 */
export function withMinSpan(lo: number, hi: number, minSpan: number | undefined, limits?: [number, number]): [number, number] {
  const [l0, l1] = limits && limits[1] > limits[0] ? limits : [-Infinity, Infinity];
  let a = Math.max(lo, l0);
  let b = Math.min(hi, l1);
  if (!(b >= a)) return [lo, hi];
  if (typeof minSpan === 'number' && Number.isFinite(minSpan) && minSpan > 0 && b - a < minSpan) {
    const mid = (a + b) / 2;
    a = mid - minSpan / 2;
    b = mid + minSpan / 2;
    if (a < l0) [a, b] = [l0, b + (l0 - a)];
    if (b > l1) [a, b] = [a - (b - l1), l1];
    a = Math.max(a, l0);
    b = Math.min(b, l1);
  }
  return b > a ? [a, b] : [lo, hi];
}

/**
 * Gráfico de líneas SVG propio: líneas de 2px, rejilla hairline, cruz que se ajusta al X más
 * cercano y tooltip con todas las series. Teclado: ←/→ recorre los puntos. Leyenda si ≥2 series.
 */
export function LineChart({ series, height = 180, yFormat = (v) => num(v, 0), xFormat, yDomain, minSpan, yLimits, refLines, area, ariaLabel, className }: LineChartProps) {
  const [ref, width] = useElementWidth<HTMLDivElement>(560);
  const [hover, setHover] = useState<number | null>(null);

  const isDate = series.some((s) => s.points.some((p) => typeof p.x === 'string'));
  const toX = (x: number | string) => (typeof x === 'string' ? new Date(x).getTime() : x);
  const fmtX = xFormat ?? ((x: number) => (isDate ? shortDate(x) : num(x, 0)));

  const prepared = useMemo(
    () =>
      series.map((s, i) => ({
        ...s,
        color: s.color ?? SERIES_COLORS[i % SERIES_COLORS.length],
        pts: s.points
          .map((p) => ({ x: toX(p.x), y: p.y, faint: p.faint === true }))
          .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
          .sort((a, b) => a.x - b.x),
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [series],
  );
  const xs = useMemo(() => [...new Set(prepared.flatMap((s) => s.pts.map((p) => p.x)))].sort((a, b) => a - b), [prepared]);
  // la escala la fijan los puntos fiables (los huecos solo si no hay otros)
  const solidY = prepared.flatMap((s) => s.pts.filter((p) => !p.faint).map((p) => p.y));
  const allY = (solidY.length ? solidY : prepared.flatMap((s) => s.pts.map((p) => p.y))).concat((refLines ?? []).map((r) => r.y));
  if (!xs.length || !allY.length) return <div className={cx('text-[12px] text-ink-3', className)}>Sin datos suficientes</div>;

  let [ylo, yhi] = yDomain ?? [Math.min(...allY), Math.max(...allY)];
  if (!yDomain) {
    const [dataLo, dataHi] = [ylo, yhi];
    // Rango prácticamente nulo (serie constante o diferencias por debajo de la precisión de coma flotante,
    // p. ej. 1500 y 1500.0000000000002): se trata como constante y se rellena en proporción al valor; con `minSpan`,
    // sin relleno propio: lo abre withMinSpan (todos los puntos al 100 % → eje 90 %–100 %, nunca 96 %–104 %).
    const span = yhi - ylo;
    const flat = !(span > Math.max(Math.abs(ylo), Math.abs(yhi)) * 1e-9);
    const padY = flat ? (minSpan && minSpan > 0 ? 0 : Math.abs(yhi) * 0.05 || 1) : span * 0.12;
    [ylo, yhi] = withMinSpan(ylo - padY, yhi + padY, minSpan, yLimits);
    // el recorte a los límites nunca deja fuera un dato
    ylo = Math.min(ylo, dataLo);
    yhi = Math.max(yhi, dataHi);
  }
  // Valores desbordados (±1e308…) no se pueden escalar: mejor un aviso que un SVG con coordenadas NaN.
  if (!Number.isFinite(ylo) || !Number.isFinite(yhi) || !(yhi > ylo)) return <div className={cx('text-[12px] text-ink-3', className)}>Sin datos suficientes</div>;
  // marcas que el formato distingue (nunca «0,281 · 0,281 · 0,281»); pueden ampliar un poco el dominio automático
  const axis = yAxisTicks(ylo, yhi, yFormat, { fixedDomain: !!yDomain });
  const ticks = axis.ticks;
  ylo = axis.lo;
  yhi = axis.hi;
  const yLabelW = Math.max(28, ...ticks.map((t) => yFormat(t).length * 7 + 8));
  const m = { l: yLabelW, r: 12, t: 8, b: 24 };
  const W = Math.max(200, width);
  const H = height + m.t + m.b;
  const iw = W - m.l - m.r;
  const xlo = xs[0];
  const xhi = xs[xs.length - 1];
  const sx = (x: number) => m.l + (xhi === xlo ? iw / 2 : ((x - xlo) / (xhi - xlo)) * iw);
  const sy = (y: number) => m.t + (1 - (y - ylo) / (yhi - ylo || 1)) * height;
  /** y de un punto hueco, recortada al área del gráfico */
  const syIn = (y: number) => Math.min(m.t + height, Math.max(m.t, sy(y)));

  // Marcas del eje X. Fechas: por TIEMPO (días/semanas/meses redondos), así la separación refleja el calendario.
  // Números: valores de los datos repartidos. En ambos casos se descartan las etiquetas que se solaparían.
  const xTickCount = Math.max(2, Math.min(10, Math.floor(iw / (isDate ? 64 : 72))));
  let rawTicks: { x: number; label: string }[];
  if (isDate) {
    const { ticks, step } = timeTicks(xlo, xhi, xTickCount);
    const multiYear = new Date(xlo).getFullYear() !== new Date(xhi).getFullYear();
    rawTicks = (ticks.length ? ticks : [xlo]).map((t) => ({ x: t, label: timeTickLabel(t, step, multiYear) }));
  } else {
    const picked = xs.length <= xTickCount ? xs : Array.from({ length: xTickCount }, (_, i) => xs[Math.round((i * (xs.length - 1)) / (xTickCount - 1))]);
    rawTicks = [...new Set(picked)].map((x) => ({ x, label: fmtX(x) }));
  }
  const xTicks: { x: number; label: string; cx: number }[] = [];
  let prevRight = -Infinity;
  for (const t of rawTicks) {
    const w = labelWidth(t.label);
    // centro de la etiqueta, desplazado lo justo para no salirse del área del gráfico
    const cxl = Math.min(Math.max(sx(t.x), m.l + w / 2 - 4), W - m.r - w / 2 + 4);
    if (cxl - w / 2 < prevRight + 8) continue;
    xTicks.push({ ...t, cx: cxl });
    prevRight = cxl + w / 2;
  }

  const nearestIndex = (px: number) => {
    let best = 0;
    let bd = Infinity;
    xs.forEach((x, i) => {
      const d = Math.abs(sx(x) - px);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    return best;
  };
  const onMove = (e: PointerEvent<SVGRectElement>) => {
    const rect = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect();
    setHover(nearestIndex(((e.clientX - rect.left) / rect.width) * W));
  };
  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    if (e.key === 'ArrowRight') setHover((h) => Math.min(xs.length - 1, (h ?? -1) + 1));
    else if (e.key === 'ArrowLeft') setHover((h) => Math.max(0, (h ?? xs.length) - 1));
    else if (e.key === 'Escape') setHover(null);
    else return;
    e.preventDefault();
  };

  const hx = hover !== null ? xs[hover] : null;
  const readout =
    hx !== null
      ? prepared.map((s) => {
          let best = s.pts[0];
          for (const p of s.pts) if (Math.abs(p.x - hx) < Math.abs(best.x - hx)) best = p;
          return { s, p: best, exact: best && best.x === hx };
        })
      : [];
  const tipLeft = hx !== null ? sx(hx) : 0;

  return (
    <div className={cx('w-full', className)}>
      {prepared.length >= 2 && (
        <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink-2">
          {prepared.map((s) => (
            <li key={s.id} className="inline-flex items-center gap-1.5">
              <span className="h-[2px] w-3.5 rounded-full" style={{ background: s.color }} aria-hidden="true" />
              {s.label}
            </li>
          ))}
        </ul>
      )}
      <div ref={ref} className="relative w-full">
        <svg
          width={W}
          height={H}
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={ariaLabel}
          tabIndex={0}
          onKeyDown={onKey}
          onBlur={() => setHover(null)}
          className="block max-w-full overflow-visible focus-visible:outline-offset-4"
        >
          {ticks.map((t) => (
            <g key={t}>
              <line x1={m.l} x2={W - m.r} y1={sy(t)} y2={sy(t)} stroke="rgb(var(--c-line))" strokeWidth={1} />
              <text x={m.l - 8} y={sy(t)} dy="0.32em" textAnchor="end" className="fill-ink-3 font-mono text-[10.5px]">
                {yFormat(t)}
              </text>
            </g>
          ))}
          {(refLines ?? []).map((r) => (
            <g key={r.label}>
              <line x1={m.l} x2={W - m.r} y1={sy(r.y)} y2={sy(r.y)} stroke="rgb(var(--c-ink-3))" strokeWidth={1} opacity={0.7} />
              <text x={W - m.r} y={sy(r.y) - 4} textAnchor="end" className="fill-ink-3 text-[10.5px]">
                {r.label}
              </text>
            </g>
          ))}
          {xTicks.map((t, i) => (
            <g key={`${t.x}-${i}`}>
              {isDate && <line x1={sx(t.x)} x2={sx(t.x)} y1={m.t + height} y2={m.t + height + 4} stroke="rgb(var(--c-line-strong))" strokeWidth={1} />}
              <text x={t.cx} y={H - 6} textAnchor="middle" className="fill-ink-3 text-[10.5px]">
                {t.label}
              </text>
            </g>
          ))}
          {prepared.map((s) => {
            if (!s.pts.length) return null;
            const solid = s.pts.filter((p) => !p.faint);
            const d = solid.map((p, i) => `${i ? 'L' : 'M'}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join('');
            const last = solid[solid.length - 1];
            return (
              <g key={s.id}>
                {area && prepared.length === 1 && last && (
                  <path d={`${d}L${sx(last.x).toFixed(1)},${m.t + height}L${sx(solid[0].x).toFixed(1)},${m.t + height}Z`} fill={s.color} opacity={0.1} />
                )}
                {d && <path d={d} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />}
                {last && <circle cx={sx(last.x)} cy={sy(last.y)} r={4} fill={s.color} stroke="rgb(var(--c-surface-1))" strokeWidth={2} />}
                {s.pts
                  .filter((p) => p.faint)
                  .map((p) => (
                    <circle key={p.x} cx={sx(p.x)} cy={syIn(p.y)} r={3.5} fill="rgb(var(--c-surface-1))" stroke={s.color} strokeWidth={1.5} strokeDasharray={sy(p.y) === syIn(p.y) ? undefined : '2 1.5'} />
                  ))}
              </g>
            );
          })}
          {hx !== null && (
            <g pointerEvents="none">
              <line x1={sx(hx)} x2={sx(hx)} y1={m.t} y2={m.t + height} stroke="rgb(var(--c-ink-3))" strokeWidth={1} />
              {readout.map(({ s, p }) =>
                p ? (
                  <circle
                    key={s.id}
                    cx={sx(p.x)}
                    cy={p.faint ? syIn(p.y) : sy(p.y)}
                    r={4.5}
                    fill={p.faint ? 'rgb(var(--c-surface-1))' : s.color}
                    stroke={p.faint ? s.color : 'rgb(var(--c-surface-1))'}
                    strokeWidth={2}
                  />
                ) : null,
              )}
            </g>
          )}
          <rect
            x={m.l}
            y={m.t}
            width={iw}
            height={height}
            fill="transparent"
            onPointerMove={onMove}
            onPointerLeave={() => setHover(null)}
          />
        </svg>
        {hx !== null && (
          <div
            className="pointer-events-none absolute top-0 z-20 min-w-[120px] rounded-lg border border-line-strong bg-surface-2 px-2.5 py-2 text-[12px] shadow-pop"
            style={{ left: Math.min(Math.max(tipLeft + 12, 0), W - 160) }}
            aria-hidden="true"
          >
            <div className="mb-1 text-2xs text-ink-3">{fmtX(hx)}</div>
            {readout.map(({ s, p }) =>
              p ? (
                <div key={s.id} className="flex items-center justify-between gap-3">
                  <span className="inline-flex items-center gap-1.5 text-ink-2">
                    <span className="h-[2px] w-3 rounded-full" style={{ background: s.color }} />
                    {s.label}
                  </span>
                  <span className="num font-semibold text-ink-1">{yFormat(p.y)}</span>
                </div>
              ) : null,
            )}
          </div>
        )}
      </div>
    </div>
  );
}
