/**
 * Piezas de la página «Aprendizaje» (/aprendizaje). Utilidades puras en lib/learning.ts.
 * Dos series que nunca se mezclan: «En vivo» (registrado antes del partido) y «Reconstruido (backtest)».
 */
import { useId, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  CalendarClock,
  CircleCheck,
  CircleDashed,
  CircleX,
  Equal,
  Gavel,
  Lock,
  RefreshCw,
  ShieldCheck,
  type LucideIcon,
} from 'lucide-react';
import type { LearningBacktest, LearningChallenger, LearningFile, LearningLive, LearningParam, LearningRound, LearningTrend, LearningTuning, LearningUpdates, LearningWeek } from '../../../types/data';
import { Card, DataTable, EmptyState, LineChart, SegmentedControl, cx, type Column, type LinePoint, type LineSeries } from '../../components';
import { token } from '../../lib/colors';
import { useElementWidth } from '../../lib/hooks';
import { dateTime, int, longDate, num, pct, plural, shortDate, timeAgo } from '../../lib/format';
import { localizeDecimals } from '../../lib/picks';
import {
  MIN_WEEK_N,
  VOIDED_NOTE,
  accuracyHint,
  beforeSinceText,
  cadence,
  cadenceAxis,
  cadenceCaption,
  cadenceCoverage,
  cadenceDayLabels,
  cadenceWindowText,
  challengerEvidence,
  chronological,
  dayKeyTime,
  dayText,
  everyText,
  groupByParam,
  last24hText,
  lastWeeksText,
  learningHeadline,
  liveCountsText,
  liveWaitingText,
  medianNoteText,
  paramLabel,
  roundSummary,
  storedHint,
  targetPlain,
  weekNote,
  weeksSpanText,
  windowWeeks,
  type EvidenceKind,
} from '../../lib/learning';
import { CalibrationPlot, expectedCalibrationError } from '../extra/ModelCharts';

const MODEL_COLOR = token('accent-text');
const MARKET_COLOR = token('ink-2');
const ALT_COLOR = token('home');

// ---------------------------------------------------------------------------
// Insignias
// ---------------------------------------------------------------------------
const VERDICT: Record<LearningTrend['verdict'], { icon: LucideIcon; cls: string; label: string }> = {
  mejora: { icon: ArrowDownRight, cls: 'border-pos/50 text-pos', label: 'Mejora' },
  empeora: { icon: ArrowUpRight, cls: 'border-neg/50 text-neg', label: 'Empeora' },
  'sin cambio claro': { icon: Equal, cls: 'border-line-strong text-ink-2', label: 'Sin cambio claro' },
  'sin datos': { icon: CircleDashed, cls: 'border-dashed border-line-strong text-ink-3', label: 'Sin datos suficientes' },
};

/** Veredicto de una tendencia: icono + texto (nunca solo color). */
export function VerdictChip({ verdict, className }: { verdict: LearningTrend['verdict']; className?: string }) {
  const v = VERDICT[verdict];
  const Icon = v.icon;
  return (
    <span className={cx('inline-flex items-center gap-1 rounded-md border bg-surface-2 px-1.5 py-0.5 text-[11.5px] font-semibold', v.cls, className)}>
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {v.label}
    </span>
  );
}

const DECISION: Record<LearningChallenger['decision'], { icon: LucideIcon; cls: string; label: string }> = {
  adoptado: { icon: CircleCheck, cls: 'border-pos/60 text-pos', label: 'Adoptado' },
  rechazado: { icon: CircleX, cls: 'border-line-strong text-ink-2', label: 'Rechazado' },
  'sin datos': { icon: CircleDashed, cls: 'border-dashed border-line-strong text-ink-3', label: 'Sin datos' },
};

export function DecisionBadge({ decision, className }: { decision: LearningChallenger['decision']; className?: string }) {
  const d = DECISION[decision];
  const Icon = d.icon;
  return (
    <span className={cx('inline-flex shrink-0 items-center gap-1 rounded-md border bg-surface-2 px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide', d.cls, className)}>
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      {d.label}
    </span>
  );
}

/** Pastilla «Reconstruido» / «En vivo» para que las dos series no se confundan nunca. */
export function SeriesTag({ kind }: { kind: 'en-vivo' | 'reconstruido' }) {
  return kind === 'en-vivo' ? (
    <span className="inline-flex items-center gap-1.5 rounded-md border border-accent-text/50 bg-surface-2 px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-accent-text">
      <Lock className="h-3 w-3" aria-hidden="true" />
      En vivo · registrado antes del partido
    </span>
  ) : (
    <span className="inline-flex items-center gap-1.5 rounded-md border border-dashed border-line-strong bg-surface-2 px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-ink-2">
      <RefreshCw className="h-3 w-3" aria-hidden="true" />
      Reconstruido · no es un registro previo
    </span>
  );
}

/**
 * Cifra con etiqueta y nota (como MiniStat de extra/ui), pero la etiqueta y la nota se parten en líneas en lugar de
 * cortarse con «…» en móviles de 360–390 px.
 */
function Stat({ label, value, hint, emphasis }: { label: ReactNode; value: ReactNode; hint?: ReactNode; emphasis?: boolean }) {
  return (
    <div className="min-w-0 rounded-lg border border-line bg-surface-2/70 px-3 py-2">
      <div className="break-words text-[10px] font-semibold uppercase leading-tight tracking-wider text-ink-3">{label}</div>
      <div className={cx('font-display text-[22px] font-extrabold leading-tight', emphasis ? 'text-accent-text' : 'text-ink-1')}>{value}</div>
      {hint && <div className="break-words text-2xs leading-snug text-ink-3">{hint}</div>}
    </div>
  );
}

/** «30 pendientes» / «30 pendientes · 2 anuladas»: las anuladas nunca cuentan como pendientes. */
const pendingText = (live: Pick<LearningLive, 'pending' | 'voided'>) =>
  `${plural(live.pending, 'pendiente')}${live.voided > 0 ? ` · ${plural(live.voided, 'anulada', 'anuladas')}` : ''}`;

/** Una línea que explica las anuladas (solo si las hay). */
function VoidedNote({ live, className }: { live: Pick<LearningLive, 'voided'>; className?: string }) {
  if (!(live.voided > 0)) return null;
  return <p className={cx('text-2xs leading-relaxed text-ink-3', className)}>{VOIDED_NOTE}</p>;
}

// ---------------------------------------------------------------------------
// Cabecera de estado: la frase honesta + marcador modelo/mercado
// ---------------------------------------------------------------------------
function ScoreRow({ label, model, market, better }: { label: string; model: string; market: string; better: string }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-x-3 border-t border-line/70 py-2 first:border-t-0">
      <span className="min-w-0">
        <span className="block text-[12.5px] font-semibold text-ink-1">{label}</span>
        <span className="block text-2xs text-ink-3">{better}</span>
      </span>
      <span className="w-[76px] text-right font-display text-[26px] font-extrabold leading-none text-ink-1 sm:w-[92px] sm:text-[30px]">{model}</span>
      <span className="w-[76px] text-right font-display text-[26px] font-extrabold leading-none text-ink-2 sm:w-[92px] sm:text-[30px]">{market}</span>
    </div>
  );
}

export function StatusHero({ file, now }: { file: LearningFile; now: number }) {
  const h = learningHeadline(file);
  const { live, tuning, updates } = file;
  const last = tuning.rounds[0];
  const mk = h.recent?.market;
  return (
    <Card pad="none" className="relative overflow-hidden" aria-labelledby="estado-titulo">
      <div className="pointer-events-none absolute inset-y-0 left-0 w-1 bg-accent" aria-hidden="true" />
      <div className="grid gap-5 p-4 pl-5 sm:p-6 sm:pl-7 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] lg:gap-8">
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="estado-titulo" className="eyebrow text-accent-text">
              Estado actual
            </h2>
            <SeriesTag kind="en-vivo" />
          </div>
          {/* la frase ya sale formateada en español (lib/learning: int/pct/num); localizeDecimals convertiría «1.148» en «1,148» */}
          <p className="text-[17px] font-medium leading-snug text-ink-1 sm:text-[20px]">{h.sentence}</p>
          {live.trend.length > 0 && (
            <ul className="space-y-1.5" aria-label="Tendencia frente a las 4 semanas anteriores">
              {live.trend.map((t) => (
                <li key={t.metric} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-ink-2">
                  <VerdictChip verdict={t.verdict} />
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    <span className="font-semibold text-ink-1">{t.label}:</span> {localizeDecimals(t.text)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="min-w-0">
          {h.hasLive && h.recent && mk ? (
            <div className="rounded-lg border border-line bg-surface-2/60 px-3 py-2 sm:px-4">
              <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-ink-3">
                <span>{plural(mk.n, 'partido')} con cuota</span>
                <span className="w-[76px] text-right sm:w-[92px]">
                  <span className="mr-1 inline-block h-2 w-2 rounded-full bg-accent-text align-middle" aria-hidden="true" />
                  Modelo
                </span>
                <span className="w-[76px] text-right sm:w-[92px]">
                  <span className="mr-1 inline-block h-2 w-2 rounded-full bg-ink-2 align-middle" aria-hidden="true" />
                  Mercado
                </span>
              </div>
              <ScoreRow label="Acierto 1X2" better="Más es mejor" model={pct(mk.modelAccuracy, 1)} market={pct(mk.accuracy, 1)} />
              <ScoreRow label="RPS" better="Menos es mejor" model={num(mk.modelRps, 3)} market={num(mk.rps, 3)} />
              <p className="pt-1 text-2xs leading-relaxed text-ink-3">
                {lastWeeksText(h.recent.weeks)}, en los mismos partidos. Con unos cientos de partidos, diferencias de 2–3 puntos de acierto pueden ser azar.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <Stat label="Guardadas" value={int(live.records)} hint={storedHint(live)} />
              <Stat label="Liquidadas" value={int(live.settled)} hint={pendingText(live)} />
            </div>
          )}
          <dl className="mt-3 grid gap-x-4 gap-y-2 text-[12.5px] sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
            <div className="min-w-0">
              <dt className="text-2xs font-semibold uppercase tracking-wider text-ink-3">Última revisión</dt>
              <dd className="text-ink-2">{last ? `${shortDate(last.at)} · ${localizeDecimals(roundSummary(last))}` : 'Todavía no se ha hecho ninguna'}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-2xs font-semibold uppercase tracking-wider text-ink-3">Próxima revisión</dt>
              <dd className="text-ink-2">{nextDueText(tuning, now)}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-2xs font-semibold uppercase tracking-wider text-ink-3">Publicado</dt>
              <dd className="text-ink-2" title={dateTime(updates.generatedAt)}>
                {timeAgo(updates.generatedAt, new Date(now))}
                {/* la mediana solo cubre lo registrado: con menos de 7 días de registro, se dice desde cuándo */}
                {updates.medianGapHours !== undefined ? ` · ${everyText(updates.medianGapHours)} ${medianNoteText(cadenceCoverage(updates, now))}` : ''}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-2xs font-semibold uppercase tracking-wider text-ink-3">Predicciones en vivo</dt>
              <dd className="text-ink-2">{liveCountsText(live)}</dd>
            </div>
          </dl>
          <VoidedNote live={live} className="mt-2" />
        </div>
      </div>
    </Card>
  );
}

function nextDueText(t: LearningTuning, now: number): string {
  if (!t.nextDue) return 'En la próxima actualización';
  const due = Date.parse(t.nextDue);
  if (due <= now) return 'Pendiente: se hará en la próxima actualización';
  const days = Math.ceil((due - now) / 86_400_000);
  return `${shortDate(t.nextDue)} (${days <= 1 ? 'en menos de 1 día' : `en ${days} días`})`;
}

// ---------------------------------------------------------------------------
// Gráficos semanales
// ---------------------------------------------------------------------------
type MainMetric = 'acierto' | 'rps' | 'brier';

/**
 * Punto semanal: x = medianoche LOCAL del lunes (así cae sobre las marcas de los lunes y el tooltip dice el mismo día en
 * cualquier zona horaria); hueco si la semana está en curso o la serie tiene menos de MIN_WEEK_N partidos esa semana.
 */
function weekPoint(w: LearningWeek, y: number | undefined, n: number): LinePoint {
  const t = dayKeyTime(w.from);
  return { x: Number.isFinite(t) ? new Date(t).toISOString() : '', y: y ?? NaN, faint: w.partial === true || n < MIN_WEEK_N };
}

/** Tooltip de una semana: «sem. lun 30 nov (en curso)» / «sem. lun 8 jun (solo 8 partidos)». */
function weekTip(weeks: readonly LearningWeek[], n: (w: LearningWeek) => number = (w) => w.n) {
  const byX = new Map(weeks.map((w) => [dayKeyTime(w.from), w]));
  return (x: number) => {
    const w = byX.get(x);
    if (!w) return `sem. ${shortDate(x)}`;
    const note = w.partial ? ' (en curso)' : n(w) < MIN_WEEK_N ? ` (solo ${plural(n(w), 'partido')})` : '';
    return `sem. ${dayText(w.from)}${note}`;
  };
}

const anyFaint = (series: readonly LineSeries[]) => series.some((s) => s.points.some((p) => p.faint && Number.isFinite(p.y)));

/** Nota de los puntos huecos (solo si los hay). */
function FaintNote({ show }: { show: boolean }) {
  if (!show) return null;
  return (
    <p className="flex items-center gap-1.5 text-2xs text-ink-3">
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" className="shrink-0">
        <circle cx="5" cy="5" r="3.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
      </svg>
      Punto hueco: semana en curso o con menos de {MIN_WEEK_N} partidos en esa serie. Poco fiable: no se une a la línea ni fija la escala.
    </p>
  );
}

function mainSeries(weeks: LearningWeek[], metric: MainMetric): LineSeries[] {
  const ws = chronological(weeks);
  if (metric === 'brier') {
    return [{ id: 'model', label: 'Modelo · Brier 1X2', color: MODEL_COLOR, points: ws.filter((w) => Number.isFinite(w.brier)).map((w) => weekPoint(w, w.brier, w.n)) }];
  }
  const mk = ws.filter((w) => w.market && w.market.n > 0);
  const pick = metric === 'acierto' ? (['modelAccuracy', 'accuracy'] as const) : (['modelRps', 'rps'] as const);
  const all = metric === 'acierto' ? (w: LearningWeek) => w.accuracy : (w: LearningWeek) => w.rps;
  const series: LineSeries[] = [
    { id: 'model', label: 'Modelo (mismos partidos)', color: MODEL_COLOR, points: mk.map((w) => weekPoint(w, w.market![pick[0]], w.market!.n)) },
    { id: 'market', label: 'Mercado', color: MARKET_COLOR, points: mk.map((w) => weekPoint(w, w.market![pick[1]], w.market!.n)) },
  ];
  if (!mk.length) series.splice(0, 2, { id: 'model', label: 'Modelo', color: MODEL_COLOR, points: ws.map((w) => weekPoint(w, all(w), w.n)) });
  return series;
}

const METRIC_OPTIONS: { value: MainMetric; label: string }[] = [
  { value: 'acierto', label: 'Acierto' },
  { value: 'rps', label: 'RPS' },
  { value: 'brier', label: 'Brier' },
];

const METRIC_NOTE: Record<MainMetric, string> = {
  acierto: 'Porcentaje de partidos en que el resultado más probable (1, X o 2) acertó. Modelo y mercado, en los mismos partidos con cuota.',
  rps: 'Error de la probabilidad 1X2 completa (0 = perfecto; menos es mejor). Es la medida principal: premia dar buenas probabilidades, no solo acertar el favorito.',
  brier: 'Error cuadrático de las tres probabilidades 1X2 (menos es mejor). Solo del modelo, en todos sus partidos.',
};

/**
 * Alto mínimo del eje Y de los gráficos semanales (LineChart → minSpan), en unidades de cada métrica: del orden de un
 * cambio semanal que importa. Una diferencia menor (0,0008 de RPS entre modelo y mercado) es ruido con muestras de una
 * semana y no debe llenar todo el alto del gráfico como si fuera grande:
 *  - acierto 1X2: 10 puntos (con ~200 partidos en una semana, el error típico de un porcentaje ronda los 3,5 puntos);
 *  - RPS 1X2 (~0,19–0,23): 0,020 (modelo y mercado suelen diferir en milésimas; una semana con sorpresas sube 0,01–0,02);
 *  - Brier 1X2 (suma de las tres probabilidades, ~0,55–0,62): 0,040;
 *  - Brier de mercados de dos salidas (goles, ambos marcan, córners, tarjetas; ~0,22–0,25): 0,020.
 * `yLimits`: el eje nunca sale del rango posible de la métrica, ni por el relleno ni por la apertura (porcentajes entre
 * 0 y 100 %, errores no negativos): con todos los puntos al 100 % el eje va del 90 % al 100 %.
 */
const AXIS: Record<MainMetric | 'side', { minSpan: number; yLimits: [number, number] }> = {
  acierto: { minSpan: 0.1, yLimits: [0, 1] },
  rps: { minSpan: 0.02, yLimits: [0, 1] },
  brier: { minSpan: 0.04, yLimits: [0, 2] },
  side: { minSpan: 0.02, yLimits: [0, 1] },
};

export function WeeklyMainChart({ weeks, label }: { weeks: LearningWeek[]; label: string }) {
  const [metric, setMetric] = useState<MainMetric>('acierto');
  const series = useMemo(() => mainSeries(weeks, metric), [weeks, metric]);
  const paired = metric !== 'brier' && weeks.some((w) => w.market && w.market.n > 0);
  const tip = useMemo(() => weekTip(weeks, paired ? (w) => w.market?.n ?? 0 : undefined), [weeks, paired]);
  const fmt = metric === 'acierto' ? (v: number) => pct(v, 0) : (v: number) => num(v, 3);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-display text-[17px] font-bold uppercase tracking-wide text-ink-1">1X2 por semana</h3>
        <SegmentedControl ariaLabel={`Métrica del gráfico semanal (${label})`} size="sm" value={metric} onChange={setMetric} options={METRIC_OPTIONS} />
      </div>
      <p className="text-[12px] text-ink-3">{METRIC_NOTE[metric]}</p>
      <LineChart
        series={series}
        height={200}
        yFormat={fmt}
        xFormat={tip}
        minSpan={AXIS[metric].minSpan}
        yLimits={AXIS[metric].yLimits}
        ariaLabel={`${label}: ${METRIC_OPTIONS.find((o) => o.value === metric)!.label} semanal del modelo${metric === 'brier' ? '' : ' y del mercado'} (${plural(weeks.length, 'semana')})`}
      />
      <FaintNote show={anyFaint(series)} />
    </div>
  );
}

type SideMetric = 'goles' | 'stats';

export function WeeklySideChart({ weeks, label }: { weeks: LearningWeek[]; label: string }) {
  const hasStats = weeks.some((w) => w.corners || w.cards);
  const [metric, setMetric] = useState<SideMetric>('goles');
  const ws = chronological(weeks);
  const m = hasStats ? metric : 'goles';
  const series: LineSeries[] =
    m === 'goles'
      ? [
          { id: 'ou', label: 'Más/menos 2,5 goles', color: MODEL_COLOR, points: ws.filter((w) => w.ou25).map((w) => weekPoint(w, w.ou25!.brier, w.ou25!.n)) },
          { id: 'btts', label: 'Ambos marcan', color: ALT_COLOR, points: ws.filter((w) => w.btts).map((w) => weekPoint(w, w.btts!.brier, w.btts!.n)) },
        ]
      : [
          { id: 'corners', label: 'Córners', color: MODEL_COLOR, points: ws.filter((w) => w.corners).map((w) => weekPoint(w, w.corners!.brier, w.corners!.n)) },
          { id: 'cards', label: 'Tarjetas', color: ALT_COLOR, points: ws.filter((w) => w.cards).map((w) => weekPoint(w, w.cards!.brier, w.cards!.n)) },
        ];
  const any = series.some((s) => s.points.length);
  // el tooltip nombra el tamaño de la muestra más pequeña de las dos series de esa semana
  const sideN = (w: LearningWeek) => {
    const ns = (m === 'goles' ? [w.ou25?.n, w.btts?.n] : [w.corners?.n, w.cards?.n]).filter((x): x is number => x !== undefined);
    return ns.length ? Math.min(...ns) : w.n;
  };
  const tip = weekTip(ws, sideN);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-display text-[17px] font-bold uppercase tracking-wide text-ink-1">Otros mercados</h3>
        {hasStats && (
          <SegmentedControl
            ariaLabel={`Mercados del gráfico (${label})`}
            size="sm"
            value={metric}
            onChange={setMetric}
            options={[
              { value: 'goles', label: 'Goles' },
              { value: 'stats', label: 'Estadísticas' },
            ]}
          />
        )}
      </div>
      <p className="text-[12px] text-ink-3">
        Brier por semana (menos es mejor; 0,250 equivale a decir siempre 50 %).{m === 'stats' ? ' Media de las líneas de córners 8,5/9,5/10,5 y tarjetas 3,5/4,5.' : ''}
      </p>
      {any ? (
        <>
          <LineChart series={series} height={180} yFormat={(v) => num(v, 3)} xFormat={tip} minSpan={AXIS.side.minSpan} yLimits={AXIS.side.yLimits} refLines={[{ y: 0.25, label: '50/50' }]} ariaLabel={`${label}: Brier semanal de ${m === 'goles' ? 'más/menos 2,5 goles y ambos marcan' : 'córners y tarjetas'}`} />
          <FaintNote show={anyFaint(series)} />
        </>
      ) : (
        <p className="text-[12.5px] text-ink-3">Aún sin semanas liquidadas en estos mercados.</p>
      )}
    </div>
  );
}

/** Tabla semanal (vista de datos del gráfico), con las semanas en curso o con pocos partidos marcadas. */
export function WeeksTable({ weeks, caption }: { weeks: LearningWeek[]; caption: string }) {
  const columns: Column<LearningWeek>[] = [
    {
      key: 'week',
      header: 'Semana',
      sticky: true,
      sortValue: (w) => w.from,
      className: 'whitespace-nowrap',
      cell: (w) => {
        const note = weekNote(w);
        return (
          <span className="inline-flex items-center gap-1.5">
            <span className="font-semibold text-ink-1">{dayText(w.from)}</span>
            {note && <span className="rounded border border-dashed border-line-strong px-1 text-[10px] font-semibold uppercase tracking-wide text-ink-3">{note}</span>}
          </span>
        );
      },
    },
    { key: 'n', header: 'N', title: 'Partidos liquidados', numeric: true, sortValue: (w) => w.n, cell: (w) => int(w.n) },
    { key: 'acc', header: 'Acierto', numeric: true, sortValue: (w) => w.accuracy, cell: (w) => pct(w.accuracy, 1) },
    { key: 'rps', header: 'RPS', numeric: true, firstDir: 'asc', sortValue: (w) => w.rps, cell: (w) => num(w.rps, 3) },
    { key: 'brier', header: 'Brier', numeric: true, firstDir: 'asc', hideBelow: 'sm', sortValue: (w) => w.brier, cell: (w) => num(w.brier, 3) },
    { key: 'mn', header: 'Con cuota', title: 'Partidos con cuota del mercado', numeric: true, hideBelow: 'md', sortValue: (w) => w.market?.n, cell: (w) => (w.market ? int(w.market.n) : '—') },
    {
      key: 'macc',
      header: 'Mod. / merc.',
      title: 'Acierto del modelo y del mercado en los mismos partidos con cuota',
      numeric: true,
      sortValue: (w) => w.market?.modelAccuracy,
      cell: (w) => (w.market ? `${pct(w.market.modelAccuracy)} / ${pct(w.market.accuracy)}` : '—'),
    },
  ];
  const partial = weeks.some((w) => w.partial);
  const few = weeks.some((w) => !w.partial && w.n < MIN_WEEK_N);
  // «las dos» solo si se han explicado los dos tipos; con uno, singular o plural según cuántas semanas marca
  const flagged = weeks.filter((w) => w.partial || w.n < MIN_WEEK_N).length;
  const hollow =
    partial && few
      ? 'Las dos se ven huecas en el gráfico y no fijan su escala.'
      : flagged === 1
        ? 'Se ve hueca en el gráfico y no fija su escala.'
        : 'Se ven huecas en el gráfico y no fijan su escala.';
  return (
    <div className="space-y-2">
      <DataTable columns={columns} rows={weeks} rowKey={(w) => w.week} caption={caption} initialSort={{ key: 'week', dir: 'desc' }} dense maxHeight={360} />
      {(partial || few) && (
        <p className="text-2xs leading-relaxed text-ink-3">
          {partial ? '«En curso»: la semana aún no ha terminado y solo cuenta los partidos ya jugados. ' : ''}
          {few ? `«Pocos partidos»: menos de ${MIN_WEEK_N}, cifras muy poco fiables. ` : ''}
          {hollow}
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Registro en vivo
// ---------------------------------------------------------------------------

export function LiveBlock({ live }: { live: LearningLive }) {
  const [cal, setCal] = useState<'x12' | 'ou25'>('x12');
  const bins = live.calibration[cal];
  const ece = expectedCalibrationError(bins);
  if (!live.settled || !live.weeks.length) {
    return (
      <EmptyState
        icon={<Lock />}
        title="Aún no hay partidos liquidados"
        description={
          live.records
            ? liveWaitingText(live)
            : 'La primera actualización con el registro activado guardará las probabilidades de los partidos de los próximos 7 días.'
        }
      />
    );
  }
  const t = live.totals;
  return (
    <div className="space-y-6">
      {t && (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Stat label="Liquidados" value={int(t.n)} hint={pendingText(live)} />
            {/* la cifra: el modelo en todos sus partidos; la pista compara modelo y mercado en los MISMOS partidos con cuota */}
            <Stat label="Acierto 1X2" value={pct(t.accuracy, 1)} hint={accuracyHint(t)} emphasis />
            <Stat label="RPS" value={num(t.rps, 3)} hint={t.market ? `mod. ${num(t.market.modelRps, 3)} · merc. ${num(t.market.rps, 3)}` : 'menos es mejor'} />
            <Stat label="Brier 1X2" value={num(t.brier, 3)} hint={live.since ? `desde el ${shortDate(live.since)}` : undefined} />
          </div>
          <VoidedNote live={live} />
        </div>
      )}
      <div className="grid gap-6 xl:grid-cols-2">
        <Card>
          <WeeklyMainChart weeks={live.weeks} label="Registro en vivo" />
        </Card>
        <Card>
          <WeeklySideChart weeks={live.weeks} label="Registro en vivo" />
        </Card>
      </div>
      <details className="group">
        <summary className="btn-ghost -mx-2.5 cursor-pointer text-[13px]">Ver la tabla semanal del registro en vivo</summary>
        <div className="mt-2">
          <WeeksTable weeks={live.weeks} caption="Registro en vivo por semana (inicio de la semana, lunes)" />
        </div>
      </details>
      {/* 2/5 y 3/5 desde xl: las seis columnas de la tabla por versión caben sin scroll (a 1280 px, a partes iguales, no) */}
      <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] 2xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card>
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-display text-[17px] font-bold uppercase tracking-wide text-ink-1">Calibración en vivo</h3>
            <SegmentedControl
              ariaLabel="Mercado de la calibración"
              size="sm"
              value={cal}
              onChange={setCal}
              options={[
                { value: 'x12', label: '1X2' },
                { value: 'ou25', label: '+2,5 goles' },
              ]}
            />
          </div>
          <p className="mb-3 text-[12px] text-ink-3">
            Cuando el modelo dice «40 %», ¿ocurre 4 de cada 10 veces? Cerca de la diagonal = probabilidades fiables.
            {ece !== undefined ? ` Desviación media: ${num(ece * 100, 1)} puntos.` : ''}
          </p>
          <CalibrationPlot bins={bins} ariaLabel={`Calibración del registro en vivo (${cal === 'x12' ? '1X2' : 'más de 2,5 goles'}): probabilidad predicha frente a frecuencia observada`} />
        </Card>
        {live.byVersion.length > 0 && (
          <Card pad="none" className="overflow-hidden">
            <div className="p-4 pb-2">
              <h3 className="font-display text-[17px] font-bold uppercase tracking-wide text-ink-1">Por versión del modelo</h3>
              <p className="mt-0.5 text-[12px] text-ink-3">
                Cada predicción guarda la versión que la hizo: código y parámetros («base» = valores por defecto). Así se ve si un cambio ayudó de verdad.
              </p>
            </div>
            <VersionTable rows={live.byVersion} />
          </Card>
        )}
      </div>
    </div>
  );
}

function VersionTable({ rows }: { rows: LearningLive['byVersion'] }) {
  type Row = LearningLive['byVersion'][number];
  const columns: Column<Row>[] = [
    {
      key: 'v',
      header: 'Versión',
      sticky: true,
      sortValue: (r) => r.to,
      cell: (r) => (
        <span className="block min-w-0">
          <span className="num block text-[12px] text-ink-1">{r.code}</span>
          <span className="block text-2xs text-ink-3">{r.params === 'base' ? 'parámetros base' : `parámetros ${r.params}`}</span>
        </span>
      ),
    },
    // días de calendario (UTC del inicio del partido): el mismo día en cualquier zona horaria. Un solo día, una fecha;
    // si falta sitio, el tramo se parte tras el guion (nunca dentro de una fecha) antes que ensanchar la tabla
    {
      key: 'd',
      header: 'Partidos',
      sortValue: (r) => r.from,
      cell: (r) =>
        r.from === r.to ? (
          <span className="whitespace-nowrap">{dayText(r.from)}</span>
        ) : (
          <>
            <span className="whitespace-nowrap">{dayText(r.from)} –</span> <span className="whitespace-nowrap">{dayText(r.to)}</span>
          </>
        ),
    },
    { key: 'n', header: 'N', numeric: true, sortValue: (r) => r.n, cell: (r) => int(r.n) },
    { key: 'acc', header: 'Acierto', numeric: true, sortValue: (r) => r.accuracy, cell: (r) => pct(r.accuracy, 1) },
    { key: 'rps', header: 'RPS', numeric: true, firstDir: 'asc', sortValue: (r) => r.rps, cell: (r) => num(r.rps, 3) },
    { key: 'm', header: 'RPS merc.', title: 'RPS del mercado en los mismos partidos con cuota', numeric: true, hideBelow: 'sm', sortValue: (r) => r.market?.rps, cell: (r) => (r.market ? num(r.market.rps, 3) : '—') },
  ];
  return <DataTable columns={columns} rows={rows} rowKey={(r) => r.version} caption="Registro en vivo por versión del modelo" initialSort={{ key: 'v', dir: 'desc' }} dense />;
}

// ---------------------------------------------------------------------------
// Ajustes automáticos
// ---------------------------------------------------------------------------
export function NextReview({ tuning, now }: { tuning: LearningTuning; now: number }) {
  return (
    <Card className="flex gap-3">
      <CalendarClock className="mt-0.5 h-5 w-5 shrink-0 text-accent-text" aria-hidden="true" />
      <div className="min-w-0 space-y-1 text-[13px] text-ink-2">
        <p className="font-semibold text-ink-1">Próxima revisión: {nextDueText(tuning, now)}</p>
        {tuning.nextParams.length > 0 ? (
          <p>
            Se probarán: <span className="text-ink-1">{tuning.nextParams.map((id) => paramLabel(tuning.params, id)).join(' · ')}</span>. Cada uno contra sus valores vecinos; como mucho se adopta un cambio.
          </p>
        ) : (
          <p>Se revisarán los parámetros que toquen según la rotación de 4 semanas.</p>
        )}
      </div>
    </Card>
  );
}

const EVIDENCE_TONE: Record<EvidenceKind, string> = {
  adoptado: 'text-ink-1',
  empeora: 'text-ink-2',
  ruido: 'text-ink-2',
  comparaciones: 'text-ink-2',
  'no-confirma': 'text-ink-2',
  'efecto-lateral': 'text-ink-2',
  superado: 'text-ink-2',
  'sin-datos': 'text-ink-3',
};

function ChallengerRow({ ch, round }: { ch: LearningChallenger; round: LearningRound }) {
  const ev = challengerEvidence(ch, round);
  return (
    <li className="py-2.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="num text-[12.5px] text-ink-1">
          {localizeDecimals(ch.fromText)} <ArrowRight className="inline h-3.5 w-3.5 text-ink-3" aria-label="a" /> {localizeDecimals(ch.toText)}
        </span>
        <DecisionBadge decision={ch.decision} />
      </div>
      <p className={cx('mt-1 text-[12.5px] leading-relaxed', EVIDENCE_TONE[ev.kind])}>{ev.text}</p>
    </li>
  );
}

function RoundItem({ round, first }: { round: LearningRound; first: boolean }) {
  const groups = groupByParam(round.tested);
  const adopted = round.tested.some((t) => t.decision === 'adoptado');
  const selW = windowWeeks(round.windows.select.from, round.windows.select.to);
  return (
    <li className="relative pl-7 sm:pl-9">
      <span
        className={cx(
          'absolute left-0 top-1 flex h-5 w-5 items-center justify-center rounded-full border-2 sm:left-1',
          adopted ? 'border-pos bg-surface-1 text-pos' : 'border-line-strong bg-surface-1 text-ink-3',
        )}
        aria-hidden="true"
      >
        {adopted ? <CircleCheck className="h-3 w-3" /> : <Gavel className="h-3 w-3" />}
      </span>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <h3 className="font-display text-[18px] font-bold uppercase leading-tight text-ink-1">
          {longDate(round.at)}
          {first && <span className="ml-2 align-middle font-sans text-[11px] font-semibold normal-case tracking-normal text-accent-text">· la más reciente</span>}
        </h3>
        <span className="num min-w-0 text-2xs text-ink-3 [overflow-wrap:anywhere]">{round.id}</span>
      </div>
      <p className="mt-0.5 text-[13px] font-semibold text-ink-1">{localizeDecimals(roundSummary(round))}</p>
      <p className="mt-0.5 text-[12px] text-ink-3">
        Selección: {shortDate(round.windows.select.from)} – {shortDate(round.windows.select.to)}
        {selW ? ` (${plural(selW, 'semana')})` : ''} · {plural(round.windows.select.n, 'partido')}. Confirmación: {shortDate(round.windows.fresh.from)} – {shortDate(round.windows.fresh.to)} ·{' '}
        {plural(round.windows.fresh.n, 'partido')}.
      </p>
      <div className="mt-3 space-y-3">
        {groups.map((g) => (
          <Card key={g.paramId} pad="none" className="px-3 sm:px-4">
            <div className="flex flex-wrap items-baseline justify-between gap-x-2 border-b border-line/70 py-2">
              <span className="min-w-0 text-[13.5px] font-semibold text-ink-1 [overflow-wrap:anywhere]">{g.label}</span>
              {g.items[0]?.target && <span className="min-w-0 text-2xs text-ink-3 [overflow-wrap:anywhere]">Objetivo: error de {targetPlain(g.items[0].target)}</span>}
            </div>
            <ul className="divide-y divide-line/70">
              {g.items.map((ch) => (
                <ChallengerRow key={`${ch.paramId}-${ch.to}`} ch={ch} round={round} />
              ))}
            </ul>
          </Card>
        ))}
      </div>
    </li>
  );
}

export function RoundsTimeline({ rounds }: { rounds: LearningRound[] }) {
  if (!rounds.length) {
    return <EmptyState compact icon={<Gavel />} title="Aún no hay revisiones" description="La primera revisión semanal se hará en la próxima actualización con datos suficientes. Se publicará aquí, cambie algo o no." />;
  }
  return (
    <ol className="relative space-y-8 before:absolute before:bottom-2 before:left-[9px] before:top-2 before:w-px before:bg-line sm:before:left-[13px]" aria-label="Revisiones semanales, de la más reciente a la más antigua">
      {rounds.map((r, i) => (
        <RoundItem key={r.id} round={r} first={i === 0} />
      ))}
    </ol>
  );
}

export function ParamsList({ params, history }: { params: LearningParam[]; history: LearningTuning['history'] }) {
  const sorted = [...params].sort((a, b) => Number(b.tuned) - Number(a.tuned) || a.slot - b.slot);
  const tuned = params.filter((p) => p.tuned).length;
  if (!params.length) return <EmptyState compact icon={<ShieldCheck />} title="Sin parámetros publicados" />;
  return (
    <Card pad="none" className="overflow-hidden">
      <p className="border-b border-line px-3 py-2.5 text-[12.5px] text-ink-2 sm:px-4">
        {tuned ? (
          <>
            <strong className="font-semibold text-ink-1">{plural(tuned, 'parámetro ajustado', 'parámetros ajustados')}</strong> por la revisión semanal; el resto sigue con su valor de
            fábrica.
          </>
        ) : (
          'Todos los parámetros siguen con su valor de fábrica: ninguna revisión ha adoptado todavía ningún cambio.'
        )}
      </p>
      <ul className="divide-y divide-line/70">
        {sorted.map((p) => {
          const h = history.find((x) => x.paramId === p.id);
          return (
            <li key={p.id} className="px-3 py-2.5 sm:px-4">
              <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                <span className="min-w-0 text-[13px] font-semibold text-ink-1 [overflow-wrap:anywhere]">{p.label}</span>
                {p.tuned ? (
                  <span className="inline-flex items-center gap-1 rounded-md border border-pos/60 px-1.5 py-0.5 text-[10.5px] font-semibold uppercase tracking-wide text-pos">
                    <CircleCheck className="h-3 w-3" aria-hidden="true" />
                    Ajustado
                  </span>
                ) : (
                  <span className="rounded-md border border-line px-1.5 py-0.5 text-[10.5px] font-semibold uppercase tracking-wide text-ink-3">De fábrica</span>
                )}
              </div>
              <p className="mt-0.5 text-[12px] leading-relaxed text-ink-3">{localizeDecimals(p.description)}</p>
              <p className="mt-1 text-[12px] text-ink-2">
                <span className="text-ink-3">Activo:</span> <span className="num text-ink-1">{localizeDecimals(p.valueText)}</span>
                {p.tuned && (
                  <>
                    {' '}
                    · <span className="text-ink-3">de fábrica:</span> <span className="num">{localizeDecimals(p.defaultText)}</span>
                  </>
                )}
                {h && <span className="text-ink-3"> · cambiado el {shortDate(h.at)}</span>}
                <span className="text-ink-3"> · se revisa en el turno {p.slot} de la rotación (de 0 a 3)</span>
              </p>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/**
 * Enmiendas de la regla pre-registrada, con su fecha y su motivo (cabecera de pipeline/learning/autotune.ts). La regla
 * publicada (tuning.rule) ya las incluye; aquí se dice cuándo y por qué entró cada una.
 */
const RULE_AMENDMENTS: { title: string; text: string }[] = [
  {
    title: 'Enmienda 1 · 3-dic-2026, escrita tras una ejecución local de prueba de r-2026-12-03 (que no adoptó nada); la ronda publicada ya se rigió por ella',
    text: 'Corrección por probar varios aspirantes a la vez (Bonferroni): además del intervalo del 95 %, un límite más exigente también debe quedar por debajo de 0. Solo hace la regla más estricta.',
  },
  {
    title: 'Enmienda 2 · 3-dic-2026, desde la ronda siguiente',
    text: 'Como mucho un cambio por ronda (antes, uno por parámetro): si varios aspirantes cumplen la regla, solo se adopta el que más mejora. Además, el límite corregido se toma como se había publicado (99,6 % con 6 aspirantes), el ajuste de los goles sin línea de la casa se mide solo en esos partidos y el turno se cuenta en semanas completas desde el lunes 29-dic-2025.',
  },
];

export function RuleList({ rule }: { rule: string[] }) {
  if (!rule.length) return null;
  return (
    <details className="card group p-4">
      <summary className="flex cursor-pointer items-start gap-2 text-[13.5px] font-semibold text-ink-1">
        <Gavel className="mt-0.5 h-4 w-4 shrink-0 text-accent-text" aria-hidden="true" />
        La regla: pre-registrada el 3-dic-2026, con sus enmiendas fechadas
      </summary>
      <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-[12.5px] leading-relaxed text-ink-2 marker:text-ink-3">
        {rule.map((r) => (
          <li key={r}>{localizeDecimals(r)}</li>
        ))}
      </ol>
      <h4 className="mt-4 text-2xs font-semibold uppercase tracking-wider text-ink-3">Enmiendas (no borran nada: se añaden con fecha y motivo)</h4>
      <ul className="mt-1.5 space-y-2 text-[12.5px] leading-relaxed text-ink-2">
        {RULE_AMENDMENTS.map((a) => (
          <li key={a.title}>
            <span className="block font-semibold text-ink-1">{a.title}</span>
            {a.text}
          </li>
        ))}
      </ul>
    </details>
  );
}

// ---------------------------------------------------------------------------
// Ritmo de actualización
// ---------------------------------------------------------------------------
export function CadenceStrip({ updates, now }: { updates: LearningUpdates; now: number }) {
  const [ref, width] = useElementWidth<HTMLDivElement>(600);
  // id del rayado del tramo «sin registro» (único por instancia; sin «:», que no vale en url(#…))
  const hatchId = `sin-registro-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;
  const c = useMemo(() => cadence(updates.recentBuilds, now), [updates.recentBuilds, now]);
  // qué cubre el registro de publicaciones (builds.json): con menos de 7 días, las cifras dicen desde cuándo cuentan
  const cov = cadenceCoverage(updates, now);
  const W = Math.max(260, width);
  const H = 58;
  const m = { l: 6, r: 6 };
  // tramo mínimo de 24 h completado hacia atrás: «Ahora» siempre en el borde derecho, también con pocas publicaciones
  const { start, end } = cadenceAxis(c.builds, now);
  const span = end - start;
  const sx = (t: number) => m.l + ((t - start) / span) * (W - m.l - m.r);
  const bigGaps = c.gaps.filter((g) => g.hours > 3 && g.to >= start);
  // antes del inicio del registro no se sabe si hubo publicaciones: se marca «sin registro», nunca como un tramo vacío
  const unrecordedTo = Number.isFinite(cov.since) && cov.since > start ? Math.min(cov.since, end) : undefined;
  const days: number[] = [];
  const d = new Date(start);
  d.setHours(24, 0, 0, 0);
  for (let g = 0; d.getTime() < end && g < 10; g++) {
    days.push(d.getTime());
    d.setDate(d.getDate() + 1);
  }
  // con poco ancho (móvil y 5-7 días) se etiqueta uno de cada k días; la última no se sale por la derecha
  const dayLabels = cadenceDayLabels(days, sx, W - m.r, (t) => shortDate(t));
  const median = updates.medianGapHours !== undefined ? `mediana ${everyText(updates.medianGapHours)}` : '';
  const max = updates.maxGapHours !== undefined ? `hueco máximo ${num(updates.maxGapHours, 1)} h` : '';
  const figures = [median, max].filter(Boolean).join('; ');
  const pubs = (n: number) => plural(n, 'publicación', 'publicaciones');
  const label = !c.builds.length
    ? 'Sin publicaciones registradas.'
    : unrecordedTo !== undefined
      ? `Sin registro antes del ${dateTime(cov.since)}. Desde entonces, ${pubs(c.builds.length)} hasta ahora${figures ? `; ${figures}` : ''}.`
      : cov.partialWindow
        ? `${pubs(c.builds.length)} entre el ${dateTime(start)} y ahora${figures ? `; desde el inicio del registro (${dateTime(cov.since)}), ${figures}` : ''}.`
        : `${pubs(c.builds.length)} entre el ${dateTime(start)} y ahora${figures ? `; ${figures}` : ''}.`;
  const bandW = unrecordedTo !== undefined ? Math.max(0, sx(unrecordedTo) - sx(start)) : 0;
  return (
    <Card className="space-y-4">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Última publicación" value={timeAgo(updates.generatedAt, new Date(now)).replace(/^hace /, '')} hint={dateTime(updates.generatedAt)} />
        <Stat label="Datos ESPN" value={updates.dataUpdatedAt ? timeAgo(updates.dataUpdatedAt, new Date(now)).replace(/^hace /, '') : '—'} hint={updates.dataUpdatedAt ? 'última descarga' : 'sin dato'} />
        <Stat
          label="Ritmo (mediana)"
          value={updates.medianGapHours !== undefined ? `${num(updates.medianGapHours, 1)} h` : '—'}
          hint={cadenceWindowText(cov)}
          emphasis={updates.medianGapHours !== undefined && updates.medianGapHours <= 1.5}
        />
        <Stat label="Hueco máximo" value={updates.maxGapHours !== undefined ? `${num(updates.maxGapHours, 1)} h` : '—'} hint={last24hText(c.last24h, cov)} />
      </div>
      {c.builds.length > 0 ? (
        <div ref={ref} className="w-full">
          <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} className="block max-w-full">
            {unrecordedTo !== undefined && (
              <g data-unrecorded="">
                <defs>
                  <pattern id={hatchId} width={6} height={6} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                    <line x1={0} y1={0} x2={0} y2={6} stroke={token('ink-3')} strokeWidth={1.5} opacity={0.45} />
                  </pattern>
                </defs>
                <rect x={sx(start)} y={8} width={bandW} height={24} fill={token('surface-2')} />
                <rect x={sx(start)} y={8} width={bandW} height={24} fill={`url(#${hatchId})`} />
                {bandW >= 84 && (
                  <text x={sx(start) + bandW / 2} y={23} textAnchor="middle" className="fill-ink-2 text-[10px] font-semibold uppercase tracking-wide">
                    sin registro
                  </text>
                )}
              </g>
            )}
            {bigGaps.map((g) => (
              <rect key={g.from} x={sx(Math.max(g.from, start))} y={8} width={Math.max(1, sx(g.to) - sx(Math.max(g.from, start)))} height={24} fill={token('warn')} opacity={0.14} />
            ))}
            <line x1={m.l} x2={W - m.r} y1={32} y2={32} stroke={token('line-strong')} />
            {days.map((t) => (
              <line key={t} x1={sx(t)} x2={sx(t)} y1={4} y2={36} stroke={token('line')} strokeDasharray="2 3" />
            ))}
            {dayLabels.map((l) => (
              <text key={l.t} x={l.x} y={50} className="fill-ink-3 font-mono text-[10px]">
                {l.text}
              </text>
            ))}
            {c.builds
              .filter((t) => t >= start)
              .map((t) => (
                <line key={t} x1={sx(t)} x2={sx(t)} y1={12} y2={32} stroke={token('accent-text')} strokeWidth={2} strokeLinecap="round" />
              ))}
            <circle cx={sx(end)} cy={32} r={3.5} fill={token('ink-1')} />
          </svg>
          <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-ink-3" aria-hidden="true">
            <li className="inline-flex items-center gap-1.5">
              <span className="h-3 w-0.5 rounded bg-accent-text" />
              Publicación
            </li>
            <li className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded-sm bg-warn/20" />
              Más de 3 h sin publicar
            </li>
            {unrecordedTo !== undefined && (
              <li className="inline-flex items-center gap-1.5">
                <span
                  className="h-3 w-3 rounded-sm border border-line-strong bg-surface-2"
                  style={{ backgroundImage: `repeating-linear-gradient(45deg, ${token('ink-3', 0.45)} 0 1.5px, transparent 1.5px 4.5px)` }}
                />
                Sin registro ({beforeSinceText(cov)})
              </li>
            )}
            <li className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-ink-1" />
              Ahora
            </li>
          </ul>
        </div>
      ) : (
        <p className="text-[12.5px] text-ink-3">Aún no hay publicaciones registradas: el ritmo aparecerá tras las próximas actualizaciones.</p>
      )}
      <p className="text-[12px] leading-relaxed text-ink-3">{cadenceCaption(cov)}</p>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Reconstruido (backtest)
// ---------------------------------------------------------------------------
export function BacktestBlock({ backtest }: { backtest: LearningBacktest }) {
  const t = backtest.totals;
  if (!backtest.weeks.length) return <EmptyState compact icon={<RefreshCw />} title="Sin backtest reconstruido" />;
  return (
    <div className="space-y-4 rounded-card border border-dashed border-line-strong p-3 sm:p-4">
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <SeriesTag kind="reconstruido" />
          <span className="text-[13px] font-semibold text-ink-1">{weeksSpanText(backtest.weeks)}</span>
        </div>
        <p className="text-[12px] leading-relaxed text-ink-3">
          Predicciones recalculadas con datos anteriores a cada partido. Solo estas semanas: por eso las cifras no coinciden con las del{' '}
          <Link to="/modelo" className="link">
            backtest de la página Modelo
          </Link>
          , que cubre toda la temporada.
        </p>
      </div>
      {t && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Stat label="Partidos" value={int(t.n)} />
          <Stat label="Acierto 1X2" value={pct(t.accuracy, 1)} hint={accuracyHint(t)} />
          <Stat label="RPS" value={num(t.rps, 3)} hint={t.market ? `mod. ${num(t.market.modelRps, 3)} · merc. ${num(t.market.rps, 3)}` : undefined} />
          <Stat label="Brier 1X2" value={num(t.brier, 3)} />
        </div>
      )}
      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <WeeklyMainChart weeks={backtest.weeks} label="Backtest reconstruido" />
        </Card>
        <Card>
          <WeeklySideChart weeks={backtest.weeks} label="Backtest reconstruido" />
        </Card>
      </div>
      <details>
        <summary className="btn-ghost -mx-2.5 cursor-pointer text-[13px]">Ver la tabla semanal reconstruida</summary>
        <div className="mt-2">
          <WeeksTable weeks={backtest.weeks} caption="Backtest reconstruido por semana (inicio de la semana, lunes)" />
        </div>
      </details>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Cómo aprende
// ---------------------------------------------------------------------------
const STEPS: { icon: LucideIcon; title: string; text: ReactNode }[] = [
  {
    icon: RefreshCw,
    title: 'Se reajusta con cada resultado',
    text: 'En cada actualización vuelve a calcular el Elo, el modelo de goles Dixon-Coles, las proyecciones de córners, tarjetas, faltas y tiros y las calibraciones con todos los partidos terminados. Eso es automático y no cambia sus reglas.',
  },
  {
    icon: Lock,
    title: 'Un registro que no se puede retocar',
    text: 'Cada actualización guarda las probabilidades publicadas de los partidos de los próximos 7 días. Al empezar el partido el registro se congela: lo que se puntúa es lo que se dijo antes, no una reconstrucción.',
  },
  {
    icon: Gavel,
    title: 'Revisión semanal con regla fija',
    text: 'Cada 7 días como mínimo se prueban 3 de sus ajustes internos: el modelo actual (campeón) contra el mismo modelo con un solo valor cambiado (aspirante), en 8 semanas de partidos y en la semana siguiente, con una regla pre-registrada el 3-dic-2026. Sus enmiendas, con fecha y motivo, se publican con ella en «Ajustes automáticos».',
  },
  {
    icon: ShieldCheck,
    title: 'Nunca cambia sin evidencia',
    text: 'Solo adopta un cambio (como mucho uno por ronda) si mejora de forma significativa, se confirma en partidos nuevos y no empeora nada importante. Todas las revisiones quedan registradas, también las que no cambian nada (que son la mayoría); aquí se muestran las últimas 12.',
  },
];

export function HowItLearns({ notes }: { notes: string[] }) {
  return (
    <div className="space-y-4">
      <ol className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {STEPS.map((s, i) => {
          const Icon = s.icon;
          return (
            <li key={s.title} className="card relative overflow-hidden p-4">
              <span className="pointer-events-none absolute right-3 top-2 font-display text-[44px] font-black leading-none text-ink-1/[0.07]" aria-hidden="true">
                {i + 1}
              </span>
              <Icon className="h-5 w-5 text-accent-text" aria-hidden="true" />
              <h3 className="mt-2 font-display text-[17px] font-bold uppercase leading-tight text-ink-1">{s.title}</h3>
              <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-2">{s.text}</p>
            </li>
          );
        })}
      </ol>
      {notes.length > 0 && (
        <Card>
          <h3 className="eyebrow mb-2">Para leer bien estas cifras</h3>
          <ul className="list-disc space-y-1.5 pl-5 text-[12.5px] leading-relaxed text-ink-2 marker:text-ink-3">
            {notes.map((n) => (
              <li key={n}>{localizeDecimals(n)}</li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

export function LinksList({ links }: { links: LearningFile['links'] }) {
  if (!links.length) return null;
  return (
    <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {links.map((l) => (
        <li key={l.route}>
          <Link to={l.route} className="card card-hover flex h-full items-start justify-between gap-3 p-4">
            <span className="min-w-0">
              <span className="block text-[13.5px] font-semibold text-ink-1">{l.label}</span>
              <span className="mt-0.5 block text-[12px] leading-relaxed text-ink-3">{l.description}</span>
            </span>
            <ArrowRight className="mt-0.5 h-4 w-4 shrink-0 text-ink-3" aria-hidden="true" />
          </Link>
        </li>
      ))}
    </ul>
  );
}


