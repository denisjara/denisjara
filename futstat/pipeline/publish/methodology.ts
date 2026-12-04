/**
 * Secciones de metodología (español) de public/data/model.json, con los valores ajustados en este build.
 */
import type { BacktestSummary, Combo6File, ConfidenceFile, DailyFile, LongshotFile, ModelFile } from '../../src/types/data';
import { MODEL, UPCOMING_DAYS } from '../config';
import { MAX_EV } from '../analytics/value';
import { ELO_GOAL_WEIGHT_FACTOR, LOW_DATA_GAMES } from '../analytics/predict';
import { CUP_ONLY_TIER } from '../analytics/ratings';
import { PRIOR_N as STAT_PRIOR_N, HALF_LIFE_DAYS } from '../analytics/projections';
import { refereeOptions } from '../analytics/referee';
import { propsOppShrink } from '../analytics/playerFactors';
import { modelParam } from '../learning/overrides';
import { TUNABLE_PARAMS, ROTATION_SLOTS, paramValue, showParam } from '../learning/params';
import { RULE, adjustedIndex, adjustedQuantile, rotationFor } from '../learning/autotune';
import {
  LEDGER_CLOCK_TOLERANCE_MS,
  LEDGER_HORIZON_DAYS,
  LEDGER_RESCHEDULE_TOLERANCE_HOURS,
  LEDGER_RETENTION_DAYS,
  LEDGER_VOID_AFTER_DAYS,
} from '../learning/ledger';
import { LEARNING_ROUNDS } from '../learning/publish';
import { TREND_MIN_N, TREND_REPS, TREND_WINDOW_DAYS } from '../learning/track';
import {
  COMBO_MAX_LEGS,
  COMBO_MAX_ODDS,
  COMBO_MIN_LEGS,
  GATE_MIN_N,
  GATE_MIN_RATIO,
  LEG_MAX_ODDS,
  LEG_MIN_ODDS,
  LEG_MIN_PROB,
  MAX_PER_DAY,
  MAX_PER_KIND,
  MAX_SINGLE_ODDS,
  MIN_ODDS,
  SCORER_MIN_EXP_MINUTES,
  SCORER_MIN_PROB,
  UNPRICED_EV,
} from '../analytics/longshots';
import {
  COMBO6_CATEGORIES,
  COMPETITION_MIN_MATCHES,
  LEG_MAX_PROB as C6_LEG_MAX_PROB,
  LEG_MIN_PROB as C6_LEG_MIN_PROB,
  MARGIN_EST,
  MARGIN_TEAM_GOALS,
  MAX_LEGS as C6_MAX_LEGS,
  MAX_PER_CATEGORY as C6_MAX_PER_CATEGORY,
  MIN_CATEGORIES as C6_MIN_CATEGORIES,
  MIN_LEGS as C6_MIN_LEGS,
  POOL_PER_CATEGORY,
  TARGET_MAX as C6_TARGET_MAX,
  TARGET_MIN as C6_TARGET_MIN,
  WARNING_MIN_N as C6_WARNING_MIN_N,
  WARNING_RATIO as C6_WARNING_RATIO,
} from '../analytics/combo6';
import { lcFirst } from './util';
import type { BuildContext } from './context';

const n0 = (x: number) => Math.round(x).toLocaleString('es-ES');
const d = (x: number, k = 2) => x.toFixed(k).replace('.', ',');
const pc = (x: number, k = 0) => `${(x * 100).toFixed(k).replace('.', ',')} %`;
/** Porcentaje con el mismo redondeo que la interfaz (Intl es-ES): «Cuota alta 6+» repite cifras que la página muestra. */
const pcI = (x: number, k = 0) => `${new Intl.NumberFormat('es-ES', { minimumFractionDigits: k, maximumFractionDigits: k, useGrouping: false }).format(x * 100)} %`;
/**
 * Parámetro tal cual (sin redondear ni agrupar miles) con coma decimal: «0,0019», «0,25», «20». La página /modelo
 * muestra estas secciones sin localizar, así que TODO número que llegue al texto pasa por aquí o por d/pc/pcI/n0.
 */
export const esNum = (x: number) => String(x).replace('.', ',');
/**
 * Coma decimal en etiquetas que llegan del pipeline con punto («Más de 6.5 tiros a puerta» → «Más de 6,5 tiros a
 * puerta», «Osasuna -0.5» → «Osasuna -0,5»). Solo cambia cifras con UN punto y no pegadas a letras, así que no toca
 * versiones («1.2.3»), identificadores («ou-2.5», «v1.2»), fechas, rangos («1-0», «70–80 %») ni miles ya en español
 * («1.148», «17.294»: de 1 a 3 cifras sin 0 inicial, un punto y exactamente 3 cifras).
 */
export const esDecimals = (s: string) =>
  s.replace(/(?<![\p{L}\d_.]|[\p{L}-]-)(\d+)\.(\d+)(?!\.?\d)/gu, (m, a: string, b: string) => (/^[1-9]\d{0,2}$/.test(a) && b.length === 3 ? m : `${a},${b}`));

export interface MethodologyInput {
  ctx: BuildContext;
  backtest?: BacktestSummary;
  competitions: number;
  teams: number;
  players: number;
  valueBets: number;
  /** pronósticos de alta confianza publicados en este build (cifras del holdout) */
  confidence?: ConfidenceFile;
  /** pronósticos del día publicados en este build y resumen de sus familias adicionales (tiros, faltas, jugadores) */
  daily?: DailyFile;
  dailyFamilies?: DailyFamiliesSummary;
  /** apuestas de cuota alta (6+) publicadas en este build, con su historial fuera de muestra */
  longshots?: LongshotFile;
  /** combinada de cuota 6 con mercados mezclados publicada en este build, con su historial fuera de muestra */
  combo6?: Combo6File;
}

/** Reglas (familia · fuente) de las familias adicionales del apartado diario, con su validación fuera de muestra. */
export interface DailyFamiliesSummary {
  published: { label: string; source: string; n: number; hits: number }[];
  /** con regla pero sin validar (< 30 picks o < 80 % fuera de muestra) */
  unvalidated: { label: string; source: string; n: number; hits: number }[];
  /** familias sin ninguna regla (la probabilidad no llega a un 82 % recalibrado con muestra suficiente) */
  discarded: string[];
}

const day = (iso: string) => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—';
};

/** Acierto con n e intervalo de Wilson al 90 %: «89,8 % (2.362/2.630; Wilson 88,8–90,7 %)». */
function rateWithCi(x: { hits: number; n: number; wilsonLow?: number; wilsonHigh?: number }): string {
  const ci = x.wilsonLow !== undefined && x.wilsonHigh !== undefined ? `; Wilson 90 %: ${pc(x.wilsonLow, 1)}–${pc(x.wilsonHigh, 1)}` : '';
  return `${pc(x.n ? x.hits / x.n : 0, 1)} (${n0(x.hits)}/${n0(x.n)}${ci})`;
}

const pp = (x: number) => `${x >= 0 ? '+' : '−'}${d(Math.abs(x * 100), 1)} pp`;

/** Sección «Pronósticos de alta confianza» con las cifras reales del holdout de este build. */
export function confidenceSection(cf: ConfidenceFile | undefined, bt: BacktestSummary | undefined): ModelFile['sections'][number] {
  const body: string[] = [
    `Qué es: el pronóstico 1X2 acierta ${bt ? pc(bt.model.accuracy, 1) : 'alrededor del 52 %'} de las veces${
      bt?.market
        ? bt.modelOnMarket
          ? ` (en los ${n0(bt.marketMatches ?? 0)} partidos con cuotas de cierre, ${pc(bt.modelOnMarket.accuracy, 1)}, y el mercado en esos mismos, ${pc(bt.market.accuracy, 1)})`
          : ` (el mercado de cierre, ${pc(bt.market.accuracy, 1)}, solo en los partidos con cuotas)`
        : ''
    }, lo normal en fútbol, y no se puede llevar al 80 % para todos los partidos. Esta sección es otra cosa: entre más de 20 familias de mercados de cada partido (doble oportunidad, empate no apuesta, hándicap +1,5, más/menos goles, goles por equipo, córners y tarjetas) se publican selecciones MUY PROBABLES Y DE CUOTA BAJA. No son una ventaja frente a la casa: casi todo su acierto es estructural, como muestra la línea base de abajo.`,
  ];
  const t = cf?.track;
  const h = t?.holdout;
  if (cf && t && h && h.n > 0) {
    const cal = t.calibration;
    const b = t.baseline;
    body.push(
      `Línea base y lift: ${b ? `una estrategia fija SIN modelo (${esDecimals(b.label)}) acierta ${rateWithCi(b)} en los mismos partidos del holdout, frente a ${rateWithCi(h)} de los pronósticos` : `los pronósticos aciertan ${rateWithCi(h)}`}.` +
        (t.expectedBaseRate !== undefined && t.lift !== undefined
          ? ` Si cada pronóstico acertara como la tasa base de su familia (su selección natural, sin umbral, en todos los partidos del holdout con dato), acertarían ${pc(t.expectedBaseRate, 1)}: el modelo añade ${pp(t.lift)}.`
          : '') +
        ` La cuota justa media es ${d(t.avgFairOdds)}.`,
    );
    const fams = t.byFamily.filter((f) => f.n > 0 && f.baseRate !== undefined);
    if (fams.length) {
      body.push(
        `Por familia (holdout; acierto frente a tasa base y lift): ${fams
          .map((f) =>
            f.n >= 50
              ? `${esDecimals(f.label)} ${pc(f.hitRate ?? 0, 1)} (n = ${n0(f.n)}; Wilson ${pc(f.wilsonLow ?? 0, 1)}–${pc(f.wilsonHigh ?? 1, 1)}) frente a ${pc(f.baseRate ?? 0, 1)}, ${pp(f.lift ?? 0)}`
              : `${esDecimals(f.label)}: muestra pequeña (n = ${n0(f.n)}), sin acierto propio`,
          )
          .join('; ')}. Un lift negativo significa que publicar esa familia en todos los partidos habría acertado más que filtrarla con el modelo.`,
      );
    }
    body.push(
      'Sin fuga de datos (walk-forward): cada partido terminado de la temporada actual se predice solo con información anterior a su inicio: Elo previo, Dixon-Coles re-ajustado con partidos anteriores, parámetros de pretemporada, proyecciones de córners y tarjetas con partidos de días anteriores y cuotas de cierre. Sin cuotas, resultado y goles exigen al menos 10 partidos previos de cada equipo; córners y tarjetas, al menos 5 con ese dato.',
      'Resolución: como las casas, a 90 minutos. En partidos con prórroga o penaltis, goles y resultado se reconstruyen con los eventos de gol hasta el minuto 90 (si los eventos no cuadran con el marcador, el partido se excluye) y córners y tarjetas se excluyen (la fuente los da con la prórroga incluida). Un total de 0 tarjetas cuenta como dato ausente: sin eventos de tarjeta no se distingue de un partido sin estadísticas.',
      `Umbrales: una regla por familia y por fuente de la predicción (con cuotas / sin cuotas). La probabilidad del modelo se recalibra (Platt) con el histórico; el umbral parte de la probabilidad cuya versión recalibrada llega al 82 % y la cola (probabilidad ≥ umbral) debe acertar ≥ 82 % con al menos 80 casos y un límite inferior de Wilson (90 %) ≥ 78 %. Solo se publica la franja oro: la que acierta ≥ ${pc(cf.rules.minHitRate || 0.85)} en el histórico con el que se ajustó su regla (la franja plata, 80–85 %, acertó 79,9 % fuera de muestra y se retiró). Como mucho ${cf.rules.maxPerMatch || 2} pronósticos por partido, de temas distintos (resultado, goles, córners, tarjetas). Por encima del 93 % la selección se considera trivial y no se publica.`,
      `Validación por regla: un walk-forward mensual repite TODO el procedimiento cada mes con los partidos anteriores. Una regla (familia y fuente) solo se publica si acumula, fuera de muestra en los meses anteriores, al menos ${cf.rules.validation?.minN ?? 30} pronósticos con un acierto ≥ ${pc(cf.rules.validation?.minRate ?? 0.8)}; ${cf.rules.unvalidated ? `${n0(cf.rules.unvalidated)} reglas del procedimiento no lo cumplen y no se publican` : 'todas las reglas del procedimiento lo cumplen'}.` +
        (t.excluded?.length ? ` Excluida de antemano: ${t.excluded.map((e) => `«${esDecimals(e.label).toLowerCase()}» (${e.reason})`).join('; ')}.` : ''),
    );
    body.push(
      `Calibración frente a holdout: las reglas que se miden se ajustan solo con el 60 % más antiguo de los partidos${cal ? ` (${day(cal.from)} – ${day(cal.to)}, ${n0(cal.matches)} partidos)` : ''}, la exigencia se elige con una validación interna dentro de esa ventana y la validación por regla usa solo meses anteriores al holdout. El holdout (${day(h.from)} – ${day(h.to)}, ${n0(h.matches ?? 0)} partidos) no se usó para ajustar umbrales: ${rateWithCi(h)}${h.voids ? `; ${n0(h.voids)} nulos (empate no apuesta con empate)` : ''}.` +
        (t.virgin && t.virgin.n > 0 ? ` Tramo final (${day(t.virgin.from)} – ${day(t.virgin.to)}): ${rateWithCi(t.virgin)}.` : '') +
        ' Transparencia: las correcciones de la revisión del 18 nov 2026 (solo oro, sin «más de 2,5 tarjetas», validación por regla y resolución a 90 minutos) se decidieron después de ver el holdout y el walk-forward, así que el holdout ya no es del todo virgen para ellas. Antes de esas correcciones, con datos hasta el 14 nov, el holdout acertaba 88,8 % (2.522/2.841; Wilson 87,8–89,7 %).',
    );
    const wf = t.walkForward;
    if (wf && wf.n > 0) {
      const rates = wf.folds.filter((f) => f.n >= 50).map((f) => f.hits / f.n);
      body.push(
        `Walk-forward mensual de todo el procedimiento (${day(wf.from)} – ${day(wf.to)}; cada mes, reglas reajustadas y validadas con lo anterior): ${rateWithCi(wf)}` +
          (rates.length ? `; por mes, entre ${pc(Math.min(...rates), 1)} y ${pc(Math.max(...rates), 1)} (meses con al menos 50 pronósticos).` : '.'),
      );
    }
    body.push(
      `Producción: el mismo procedimiento aplicado a todo el historial (${n0(cf.rules.matches)} partidos), con la validación de todo el walk-forward, da ${n0(cf.rules.active)} reglas publicadas para los partidos próximos. Cada pronóstico muestra el acierto fuera de muestra de su regla con su n y su intervalo; con menos de 50 casos no se da acierto propio («muestra pequeña»).`,
    );
    const roi = t.roi;
    const wroi = t.walkForward?.roi;
    const roiText = roi
      ? ` y, con cuotas de cierre, solo ${n0(roi.bets)} de ${n0(h.picks)} picks del holdout tienen precio${roi.synthetic === roi.bets ? ' (todos sintéticos de doble oportunidad o empate no apuesta, calculados desde el 1X2)' : ''}: apostar 1 unidad a cada uno habría dado un ROI de ${roi.roi >= 0 ? '+' : '−'}${pc(Math.abs(roi.roi), 1)}`
      : wroi
        ? `; en el holdout ningún pick publicado tiene cuota de cierre y en el walk-forward solo ${n0(wroi.bets)} de ${n0(t.walkForward!.picks)} la tienen${wroi.synthetic !== undefined && wroi.synthetic >= wroi.bets - 1 ? ' (casi todas sintéticas de doble oportunidad o empate no apuesta, calculadas desde el 1X2)' : ''}: apostar 1 unidad a cada uno habría dado un ROI de ${wroi.roi >= 0 ? '+' : '−'}${pc(Math.abs(wroi.roi), 1)}`
        : '';
    body.push(
      `Advertencias: alto acierto NO es beneficio. La cuota justa media es ${d(t.avgFairOdds)}${roiText}; para el resto (goles por equipo, hándicap, córners, tarjetas) la fuente no publica cuotas y la rentabilidad no se puede medir. La cobertura es casi total (${t.coverage.matches ? pc((t.coverage.matchesWithPick ?? 0) / t.coverage.matches) : '—'} de los partidos tienen pick, unos ${d(t.coverage.picksPerMatchDay ?? t.coverage.picksPerDay, 0)} al día con partidos): no es una lista exclusiva de "apuestas seguras".`,
      `Cuotas de cierre: ESPN las entrega en el resumen del partido con la fecha del partido como marca de tiempo, así que esa marca no demuestra que sean previas. Las pruebas son empíricas: ${bt?.market ? `el favorito de cierre acierta ${pc(bt.market.accuracy, 1)} con una log-loss de ${d(bt.market.logLoss, 3)}${bt.marketMatches ? ` (n = ${n0(bt.marketMatches)})` : ''}` : 'el favorito de cierre acierta 53,9 % con una log-loss de 0,961 (n = 2.919)'}, valores típicos de cuotas previas al partido (unas cuotas contaminadas por el resultado acertarían mucho más); en la revisión del 18 nov, frente al último registro previo al partido (n = 280) la probabilidad del resultado real solo subía 0,37 pp en el cierre, sin ningún caso de más de 15 pp, y re-prediciendo el holdout con las cuotas de APERTURA el acierto era 88,9 % (con cierre, 88,8 %).`,
      'Fugas residuales mínimas (medidas en la revisión del 18 nov): la liga doméstica asignada a cada equipo y el Elo inicial usan información posterior; rehaciendo todo el contexto solo con datos hasta el final de cada día, en 5 días del holdout (231 partidos) las probabilidades no cambian y en dos días anteriores la diferencia máxima es de 0,0005, sin cambiar ningún pronóstico. Los pesos del ensamble se ajustaron el 3 nov con partidos que incluyen el holdout: con pesos alternativos (0,2/0,2/0,6 y 0,7/0,3) y reglas reajustadas solo en calibración, el holdout acertaba 88,9 % (frente a 88,8 %).',
      `Límites de la validación: el holdout cubre solo unos dos meses; los picks sin cuotas (Nations League, copas, ligas sin precios) son pocos fuera de muestra${t.bySource?.find((x) => x.source === 'estadistico') ? ` (${n0(t.bySource.find((x) => x.source === 'estadistico')!.n)})` : ''}; los intervalos de Wilson suponen picks independientes (con 2 por partido no lo son del todo; un bootstrap por día da intervalos casi iguales). Las cifras se recalculan en cada actualización.`,
    );
  } else {
    body.push('Todavía no hay suficientes partidos terminados para medir el acierto fuera de muestra: no se publican pronósticos de alta confianza.');
  }
  body.push('Juego responsable: son estimaciones estadísticas, no garantías. Solo mayores de 18 años y con dinero que puedas permitirte perder.');
  return { title: 'Pronósticos de alta confianza', body };
}

/** Sección «Pronósticos del día» con las cifras reales (walk-forward) de este build. */
export function dailySection(df: DailyFile | undefined, fam: DailyFamiliesSummary | undefined): ModelFile['sections'][number] {
  const body: string[] = [
    'Qué es: para cada partido de hoy y de los días siguientes con partidos (máximo 4 días) se reúnen TODAS las selecciones que superan una regla validada fuera de muestra —las de alta confianza (resultado, goles, córners, tarjetas) y tres grupos propios de este apartado: tiros y tiros a puerta, faltas y jugadores— con los números esperados del partido, un análisis en viñetas y una frase por pronóstico con las cifras que lo sostienen. Como mucho 2 por categoría y 8 por partido, sin redundancias (nunca «más de 6,5» y «más de 7,5» de lo mismo, ni dos pronósticos de resultado, ni dos del mismo jugador).',
    'Familias propias, mismo rigor: tiros a puerta totales y por equipo, tiros totales y faltas salen de las proyecciones binomial negativa (con partidos de días anteriores); los pronósticos de jugador («1+ tiro», «2+ tiros», «1+ tiro a puerta», «marca gol») de sus tasas por 90 minutos con líneas de jugador anteriores al partido, solo para quien tiene 60 o más minutos esperados, jugó alguno de los 2 últimos partidos de su equipo y suma 270 minutos. Cada familia y fuente (con cuotas / sin cuotas) se recalibra (Platt), solo se usa su franja oro (85 % o más en su histórico) y solo se publica si en el walk-forward mensual acumula al menos 30 pronósticos con un 80 % o más de acierto. Se resuelven con las estadísticas del partido (sin dato no se evalúa; con prórroga se excluye); si el jugador no juega, el pronóstico es nulo, como hacen las casas.',
  ];
  if (fam) {
    const list = (xs: DailyFamiliesSummary['published']) => xs.map((x) => `${esDecimals(x.label)} · ${x.source} (${n0(x.hits)}/${n0(x.n)})`).join('; ');
    body.push(
      `En este build: ${fam.published.length} reglas propias publicadas${fam.published.length ? ` — ${list(fam.published)}` : ''}.` +
        (fam.unvalidated.length ? ` No publicadas (sin validación suficiente fuera de muestra o sin franja oro): ${list(fam.unvalidated)}.` : '') +
        (fam.discarded.length ? ` Sin regla (su probabilidad no llega a un 82 % recalibrado con muestra suficiente): ${fam.discarded.map(esDecimals).join('; ')}.` : ''),
    );
  }
  const t = df?.track;
  const o = t?.overall;
  if (t && o && o.n > 0) {
    const b = t.baseline;
    body.push(
      `Récord fuera de muestra de esta misma regla de selección (walk-forward mensual del ${day(o.from)} al ${day(o.to)}, ${n0(o.matches ?? 0)} partidos; en cada mes, reglas ajustadas y validadas solo con lo anterior): ${rateWithCi(o)}${o.voids ? `, ${n0(o.voids)} nulos` : ''}.` +
        (b && b.n > 0 ? ` Una estrategia fija SIN modelo (${esDecimals(b.label)}) acierta ${rateWithCi(b)} en los mismos partidos: casi todo el acierto es estructural.` : ''),
    );
    body.push(
      `Por categoría (acierto fuera de muestra frente a la tasa base de sus familias, es decir, su selección natural sin umbral): ${t.byCategory
        .map((x) => `${esDecimals(x.label)} ${pc(x.hitRate, 1)} (${n0(x.hits)}/${n0(x.n)}${x.voids ? `, ${n0(x.voids)} nulos` : ''}${x.baseRate !== undefined ? `; base ${pc(x.baseRate, 1)}` : ''})`)
        .join('; ')}.`,
    );
    body.push(
      'Puntuación 0–100 de cada pronóstico: 50 % probabilidad recalibrada, 30 % límite inferior de Wilson (90 %) del récord fuera de muestra de su regla y 20 % lift sobre la tasa base de su familia; se restan 8 puntos si el lift es nulo o negativo (acierto puramente estructural). En el walk-forward la puntuación de cada mes solo usa el récord y las tasas base anteriores a ese mes. Los mejores del día: uno por partido, por puntuación, y como mucho 3 del mismo mercado.',
    );
    if (t.combos?.length) {
      body.push(
        `Combinadas: patas de partidos distintos (una por partido, primero las de lift positivo y como mucho 2 del mismo mercado); la probabilidad es el producto de las probabilidades recalibradas, suponiendo partidos independientes. Fuera de muestra, por día en que se pudieron formar: ${t.combos
          .map((x) => `${esDecimals(x.label).toLowerCase()} ${pc(x.hitRate, 1)} (${n0(x.hits)}/${n0(x.days)} días; ${d(x.avgLegs, 1)} patas, cuota justa media ${d(x.avgFairOdds)})`)
          .join('; ')}. Una pata nula no cuenta; cuantas más patas, más días falla.`,
      );
    }
    body.push(
      'Límites: son selecciones de cuota baja (alto acierto NO es beneficio ni ventaja frente a la casa, que cobra margen); la fuente no publica cuotas de tiros, faltas ni jugadores, así que su rentabilidad no se puede medir; los pronósticos de jugador dependen de la alineación, que no se conoce al calcularlos; los partidos de hoy ya terminados se muestran con sus pronósticos reconstruidos (reglas ajustadas sin ese partido) y resueltos, y los que están en juego con los calculados solo con información anterior al saque (última cuota previa), así que pueden diferir ligeramente de los que se vieron antes de empezar.',
    );
  } else {
    body.push('Todavía no hay suficientes partidos terminados para medir el acierto fuera de muestra: no se publican pronósticos del día.');
  }
  body.push('Juego responsable: son estimaciones estadísticas, no garantías. Solo mayores de 18 años y con dinero que puedas permitirte perder.');
  return { title: 'Pronósticos del día', body };
}

/**
 * Comprobación del historial de «Combinada cuota 6» (26-nov-2026, 1-jun → 25-nov): cifras FIJAS con fecha (no se
 * recalculan; las vigentes son las del párrafo de historial, que sí sale de cada build).
 */
export function combo6ReviewNote(): string {
  return (
    'Comprobación del 26-nov-2026 (1-jun → 25-nov, 152 días con partidos): 81 combinadas (los otros 71 días no tuvieron: en junio y julio casi no había todavía reglas validadas, o había menos de 4 partidos), 6 acertadas (7,4 %; Wilson 90 %: 3,9–13,7 %) frente a un 11,1 % previsto, con 7,05 patas de media, cuota media 6,01 (justa 9,02) y una racha de 29 combinadas falladas seguidas. ' +
    'El resultado es frágil: una primera versión daba 8 de 82, pero 2 de esos aciertos caían en días 1 de mes en los que el día local empieza antes del cambio de tramo y las reglas del tramo nuevo ya incluían partidos de ese mismo día (fuga); corregido (todo el día usa las reglas del tramo de su primer partido), quedan 6 de 81. ' +
    'Por categoría (acierto real frente a previsto en las patas elegidas): ganador 77,4 % / 75,5 % (115 patas), goles 67,3 % / 71,9 % (150), córners 81,8 % / 80,7 % (22), tiros a puerta 70,2 % / 71,6 % (104), tiros 86,8 % / 73,1 % (76), tarjetas 64,3 % / 72,1 % (28) y faltas 67,2 % / 72,4 % (64). ' +
    'Mirando todas las patas candidatas de la franja 70–80 %, tarjetas, empate no apuesta y «equipo: más de 2,5 tiros a puerta» salen 4–7 puntos optimistas y goles unos 2: la probabilidad publicada de la combinada tiende a ser algo alta.'
  );
}

/** Sección «Combinada cuota 6 (mercados mezclados)» con la regla y el historial walk-forward de este build. */
export function combo6Section(cf: Combo6File): ModelFile['sections'][number] {
  const margins = COMBO6_CATEGORIES.filter((c) => c.id !== 'jugadores')
    .map((c) => `${lcFirst(c.label)} ${pcI(MARGIN_EST[c.id])}`)
    .join(', ');
  const body: string[] = [
    `Qué es: UNA combinada al día de mercados mezclados (el ganador de un partido, los goles de otro, los córners de otro, los tiros a puerta de otro…) cuya cuota total de la casa queda entre ${C6_TARGET_MIN} y ${C6_TARGET_MAX}, elegida para que la probabilidad de acertarla sea la MÁXIMA posible. Usa las mismas predicciones, candidatos y requisitos de datos que «Pronósticos del día». Se recalcula en cada actualización (aproximadamente cada hora) y la de hoy solo usa partidos que aún no han empezado.`,
    `Patas: solo de familias con una regla VALIDADA fuera de muestra en el apartado del día; la probabilidad es la recalibrada (Platt) de esa regla y tiene que estar entre ${pcI(C6_LEG_MIN_PROB)} y ${pcI(C6_LEG_MAX_PROB)}. Por debajo la pata deja de ser «probable»; por encima su cuota casi no suma y aun así paga el margen de la casa. Una pata por partido (partidos distintos, que se tratan como independientes: la probabilidad de la combinada es el producto), de ${C6_MIN_LEGS} a ${C6_MAX_LEGS} patas, al menos ${C6_MIN_CATEGORIES} categorías distintas y como mucho ${C6_MAX_PER_CATEGORY} patas por categoría. Por partido y categoría se considera solo la pata más eficiente (la que menos probabilidad pierde por cada unidad de cuota: menor −ln p / ln cuota). Los props de jugador quedan fuera: su única regla validada («1+ tiro») acertó 86,8 % frente a una tasa base de 88,2 %, un 7,8 % se anulan porque el jugador no juega y dependen de una alineación que se publica una hora antes.`,
    `Cuota de cada pata: la de la casa cuando la fuente la da (DraftKings vía ESPN: 1X2, línea principal de goles y hándicap); doble oportunidad y empate no apuesta se DERIVAN de su 1X2 (con su margen); en el resto (córners, tarjetas, tiros, faltas, otras líneas…) la fuente no publica precio y la cuota se ESTIMA como cuota justa / (1 + margen), con márgenes típicos supuestos: ${margins}; goles de un equipo ${pcI(MARGIN_TEAM_GOALS)}. Son estimaciones, no precios: el margen real varía por casa, liga y línea (en mercados secundarios a menudo es mayor), así que la cuota que encuentres puede quedar por debajo de 6. Toda pata derivada o estimada se marca así en la página.`,
    `Por qué pocas patas moderadas y no muchas muy seguras: si la cuota de cada pata es c = 1 / (p · (1 + m)), la cuota total es 1 / (P · Π(1 + m)), con P la probabilidad combinada. Para una cuota fija de 6, P = 1 / (6 · Π(1 + m)): cada pata añadida multiplica otra vez el margen y baja la probabilidad que se puede conseguir. Con patas de un 94 % harían falta unas 20–26 para llegar a 6 y, en el historial, esas combinadas acertaban solo un 6–11 % de los días. Por eso la regla busca, entre todas las combinadas válidas, la de mayor probabilidad combinada (ramificación y poda sobre las ${POOL_PER_CATEGORY} patas más eficientes de cada categoría, exacta salvo un 0,1 % relativo), y el suelo de ${pcI(C6_LEG_MIN_PROB)} por pata impide que la búsqueda meta patas poco probables con cuota alta. El resultado típico son 6–8 patas de un 70–80 % y una probabilidad de alrededor del 11–12 % (1 de cada 8–9), por debajo del 1/6 que pagaría la cuota: el valor esperado es NEGATIVO.`,
    `Además, para Champions, Europa League, Conference, Libertadores y Sudamericana se publica la misma combinada restringida a esa competición cuando ese día tiene al menos ${COMPETITION_MIN_MATCHES} partidos con patas. Las patas nulas se quitan de la combinada (como hacen las casas); se resuelve a 90'.`,
  ];
  const h = cf.history;
  if (h.settled > 0) {
    const ci = h.wilsonLow !== undefined && h.wilsonHigh !== undefined ? `; Wilson 90 %: ${pcI(h.wilsonLow, 1)}–${pcI(h.wilsonHigh, 1)}` : '';
    const cats = h.byCategory.filter((c) => c.legs > 0);
    body.push(
      `Historial FUERA DE MUESTRA de este build (la misma regla en cada día del ${day(h.from)} al ${day(h.to)}, con predicciones y reglas ajustadas solo con datos anteriores, cuotas de cierre y resultado a 90'): ${n0(h.days)} días con partidos, ${n0(h.combos)} combinadas, ${n0(h.hits)} acertadas de ${n0(h.settled)} resueltas (${pcI(h.hitRate, 1)}${ci}; el modelo esperaba ${pcI(h.expectedHitRate, 1)}); ${d(h.avgLegs)} patas de media, cuota media ${d(h.avgBookOdds)} (justa ${d(h.avgFairOdds)}); racha más larga sin acertar: ${n0(h.longestLosingStreak)}.${
        cats.length ? ` Patas por categoría (acierto real / previsto): ${cats.map((c) => `${lcFirst(esDecimals(c.label))} ${pcI(c.hitRate, 1)} / ${pcI(c.expectedHitRate, 1)} (${n0(c.legs)})`).join(', ')}.` : ''
      } Sin ROI: la mayoría de las patas no tienen cuota real de la casa.`,
    );
  } else {
    body.push('Todavía no hay combinadas resueltas en el historial fuera de muestra.');
  }
  body.push(
    h.warning ??
      `Aviso automático: si, con ${C6_WARNING_MIN_N} o más combinadas resueltas, el límite alto de Wilson del acierto queda por debajo del ${pcI(C6_WARNING_RATIO)} de lo previsto, la página lo avisa.`,
  );
  body.push(combo6ReviewNote());
  body.push(
    'Aviso honesto: ganar esta combinada es lo raro (alrededor de 1 vez de cada 9) y a la larga se pierde dinero; con muestras así un buen mes es suerte. Solo mayores de 18 años y con dinero que puedas permitirte perder.',
  );
  return { title: 'Combinada cuota 6 (mercados mezclados)', body };
}

/**
 * Revisión independiente del historial de «Cuota alta 6+» (26-nov-2026): cifras FIJAS con fecha (no se recalculan; las
 * vigentes son las del párrafo de historial, que sí sale de cada build).
 */
export function longshotReviewNote(): string {
  return (
    'Revisión del 26-nov-2026 (1-jun → 25-nov, 152 días): un recálculo independiente de la regla (selecciones, recalibración, regla diaria, resolución a 90\' y ROI reimplementados aparte) dio exactamente las mismas cifras que el historial publicado: 185 aciertos en 1454 apuestas resueltas (12,7 %, el modelo esperaba 14,8 %) y ROI −19,8 % con la cuota de cierre (n = 709, −140,3 unidades). ' +
    'Las que el modelo veía con valor esperado POSITIVO perdieron más (337 apuestas, 34 aciertos, ROI −33,0 %) que el resto (372 apuestas, ROI −7,8 %): el valor esperado del modelo no sirve para ganar a la casa en este rango de cuotas. ' +
    'En las sorpresas la probabilidad media del modelo (14,95 %) era casi la implícita en la cuota de cierre con margen (14,93 %) y se acertó un 11,6 %: las cuotas altas pagan menos de lo que valen (sesgo favorito–no favorito), y la casa lo cobra. ' +
    'Por meses el resultado varía mucho (junio 0 de 65; julio ROI +6,2 %, n = 61; agosto −49,0 %, n = 171; noviembre +8,8 %, n = 136): un mes bueno no indica nada. Con las mismas entradas, confidence.json y daily.json no cambian al añadir este apartado.'
  );
}

/** Sección «Cuota alta 6+» con las cifras reales (walk-forward) de este build. */
export function longshotSection(lf: LongshotFile | undefined): ModelFile['sections'][number] {
  const body: string[] = [
    `Qué es: apuestas cuya cuota es ${MIN_ODDS} o más. Por definición aciertan como mucho 1 de cada ${MIN_ODDS} veces y solo se gana a la larga si la probabilidad real supera la implícita en la cuota (valor esperado positivo). Para cada apuesta se publica la probabilidad del modelo, la cuota justa (1/p), la cuota de la casa cuando la fuente la da (DraftKings vía ESPN: solo 1X2, más/menos y hándicap principales) y el valor esperado (p · cuota − 1).`,
    `Candidatos por partido (cuota de la casa si existe; si no, la justa): sorpresas 1X2 con cuota entre ${MIN_ODDS} y ${MAX_SINGLE_ODDS} (victoria del no favorito o empate); los 2 marcadores exactos más probables con cuota justa ${MIN_ODDS} o más (de la matriz de marcadores); goleadores con probabilidad de marcar entre ${d(SCORER_MIN_PROB)} y 1/${MIN_ODDS} y ${SCORER_MIN_EXP_MINUTES} o más minutos esperados (mismos jugadores elegibles que los pronósticos del día); y combinadas de ${COMBO_MIN_LEGS} a ${COMBO_MAX_LEGS} patas de PARTIDOS DISTINTOS con cuota de la casa (cada pata entre ${d(LEG_MIN_ODDS)} y ${d(LEG_MAX_ODDS)} y probabilidad de ${pcI(LEG_MIN_PROB)} o más; la de mayor valor esperado de cada partido) cuyo producto de cuotas queda entre ${MIN_ODDS} y ${COMBO_MAX_ODDS}. La probabilidad de una combinada es el producto de las de sus patas (partidos independientes).`,
    `Selección diaria: puntuación 0–100 = 40 % probabilidad respecto a la de cuota ${MIN_ODDS}, 40 % valor esperado (sin cuota de la casa se asume un valor esperado de −${pcI(Math.abs(UNPRICED_EV))}, el margen típico de marcador y goleador) y 20 % prestigio de la competición; como mucho ${MAX_PER_KIND} por tipo, sin repetir partido dentro de un tipo, y ${MAX_PER_DAY} por día. Las probabilidades se recalibran (Platt por grupo de selección, ajustado cada mes solo con días anteriores): sobre todo baja la de los goleadores, que el modelo inflaba.`,
  ];
  const t = lf?.track;
  const rows = (t?.byKind ?? []).filter((r) => r.bets > 0);
  if (t && rows.length) {
    body.push(
      `Historial FUERA DE MUESTRA (la misma regla aplicada a cada día del ${day(t.from)} al ${day(t.to)} con predicciones que solo usan datos anteriores a cada partido, resultado a 90'): ${rows
        .map((r) => {
          const settled = r.bets - (r.voids ?? 0);
          const roi = r.roi ? `; ROI contra la cuota de cierre ${r.roi.roi >= 0 ? '+' : '−'}${d(Math.abs(r.roi.roi * 100), 1)} % (n = ${n0(r.roi.bets)})` : '; sin cuota de la casa, ROI no medible';
          return `${lcFirst(esDecimals(r.label))}: ${n0(r.hits)} de ${n0(settled)} (${pcI(r.hitRate, 1)}; el modelo esperaba ${pcI(r.expectedHitRate, 1)}), cuota media ${d(r.avgOdds)}${roi}; racha más larga sin acertar ${r.longestLosingStreak ?? 0}`;
        })
        .join(' · ')}.`,
    );
    // total del apartado (suma de los tipos): aciertos sobre resueltas y ROI de las que tenían cuota de cierre en todas sus patas
    const hits = rows.reduce((s, r) => s + r.hits, 0);
    const settled = rows.reduce((s, r) => s + r.bets - (r.voids ?? 0), 0);
    const exp = settled ? rows.reduce((s, r) => s + r.expectedHitRate * (r.bets - (r.voids ?? 0)), 0) / settled : 0;
    const roiBets = rows.reduce((s, r) => s + (r.roi?.bets ?? 0), 0);
    const profit = rows.reduce((s, r) => s + (r.roi?.profit ?? 0), 0);
    if (settled > 0) {
      body.push(
        `En total: ${n0(hits)} aciertos en ${n0(settled)} apuestas resueltas (${pcI(hits / settled, 1)}${hits > 0 ? `, 1 de cada ${Math.round(settled / hits)}` : ''}; el modelo esperaba ${pcI(exp, 1)}: es optimista con las apuestas que elige)${
          roiBets > 0 ? ` y, con 1 unidad a cada una de las ${n0(roiBets)} que tenían cuota de cierre, ${profit >= 0 ? '+' : '−'}${d(Math.abs(profit), 1)} unidades (ROI ${profit >= 0 ? '+' : '−'}${d(Math.abs((profit / roiBets) * 100), 1)} %)` : ''
        }. ${
          rows.some((r) => r.roi) && rows.every((r) => !r.roi || r.roi.profit < 0)
            ? 'Ningún tipo con cuota de la casa ha ganado dinero fuera de muestra.'
            : 'Un ROI positivo con muestras así puede ser suerte: no garantiza nada.'
        }`,
      );
    }
    const cal = t.calibration.filter((b) => b.n > 0);
    if (cal.length) {
      body.push(
        `Calibración del modelo en la banda de probabilidad baja (1X2, los 3 marcadores más probables y goleadores, recalibrados walk-forward): ${cal
          .map((b) => `${pcI(b.from)}–${pcI(b.to)}: predicho ${pcI(b.predicted, 1)}, observado ${pcI(b.observed, 1)} (n = ${n0(b.n)})`)
          .join('; ')}.`,
      );
    }
    const ex = (t.byKind ?? []).filter((r) => r.excluded);
    body.push(
      ex.length
        ? `Tipos que no se publican como recomendación (exigencia: ${GATE_MIN_N} apuestas resueltas fuera de muestra y que el límite superior de Wilson del acierto llegue al ${pcI(GATE_MIN_RATIO)} de lo que prometía el modelo): ${ex.map((r) => `${lcFirst(esDecimals(r.label))} (${r.excluded})`).join('; ')}.`
        : `Todos los tipos cumplen la exigencia mínima para publicarse (${GATE_MIN_N} apuestas resueltas fuera de muestra y acierto compatible con al menos el ${pcI(GATE_MIN_RATIO)} de lo prometido), lo que NO significa que sean rentables.`,
    );
  } else {
    body.push('Todavía no hay historial suficiente para medir estas apuestas fuera de muestra: no se publica ninguna recomendación.');
  }
  body.push(
    'Límites: la casa no publica en la fuente cuotas de marcador exacto ni de goleador (sus márgenes suelen ser mucho mayores que en el 1X2), así que su valor esperado no se puede medir; el modelo apenas difiere del mercado en el 1X2 y, cuando lo hace, la casa suele tener razón; en las combinadas el margen se multiplica en cada pata; las de hoy ya jugadas se muestran con su resultado.',
  );
  body.push(
    'Cómo se mide el historial (y qué no es idéntico a producción): en los partidos pasados la fuente solo guarda la cuota de CIERRE (la última antes del saque), así que el historial la usa como entrada del modelo (componente de mercado del 1X2), para elegir las patas de las combinadas y el rango 6–15 de las sorpresas, y para el ROI. Es información anterior al partido, pero en producción las apuestas se publican con la cuota del momento, a veces días antes, y quien apueste lo hará a la cuota que encuentre. Los goleadores del historial solo se evalúan en partidos con alineaciones y minutos publicados (sin ellos no se pueden resolver); si el jugador no juega, la apuesta es nula y no cuenta en el porcentaje.',
  );
  body.push(longshotReviewNote());
  body.push('Juego responsable: la mayoría de estas apuestas pierden. Solo mayores de 18 años y con dinero que puedas permitirte perder.');
  return { title: 'Cuota alta 6+', body };
}

/**
 * Cambios de modelo integrados el 22-nov-2026 tras el banco de pruebas (pipeline/experiments, protocolo tuning / T1 / T2
 * y un único vistazo al holdout, registrado en .cache/holdout-looks.log). Cifras fijas, con fecha: no se recalculan.
 */
export function modelChangesSection(): ModelFile['sections'][number] {
  return {
    title: 'Cambios del modelo (22-nov-2026)',
    body: [
      'Protocolo: cada idea se probó en un banco de pruebas con las mismas predicciones walk-forward que producción, en una ventana de ajuste y dos de comprobación (T1 y T2), con intervalos bootstrap por días y comprobación automática de fuga. Solo lo que mejoró de forma estable se miró UNA vez en el holdout (16-sep → 21-nov-2026, 1.713 partidos, resultado a 90 minutos) antes de integrarlo.',
      `Adoptado: (1) contracción del total de goles hacia la media de la competición en partidos sin línea de goles de la casa (s = ${d(MODEL.totalShrink.s, 1)}, sin copas nacionales); (2) contracción más fuerte de las tasas de córners y tarjetas (${STAT_PRIOR_N} partidos ficticios en lugar de 6). Holdout (22-nov-2026): córners Brier 0,2463 → 0,2400 y tarjetas 0,2372 → 0,2295 (mejoras claras); más/menos 2,5 goles 0,2369 → 0,2368 y ambos marcan 0,2476 → 0,2472 (prácticamente igual); 1X2 sin cambio significativo (RPS 0,1978 → 0,1980, diferencia +0,0002 con intervalo [−0,0004; +0,0006]; acierto 55,2 % en ambos).`,
      'Probado y REVERTIDO: una ventaja local por grupo de competiciones para convertir el Elo en 1X2 (ligas europeas 50, copas europeas 25, continentales europeas 80, ligas americanas 70, continentales americanas 75 puntos). Mejoraba en ajuste y T2, pero en el holdout no se repitió (+0,00015 de RPS, n.s.; peor en competiciones continentales, +0,00122 [+0,00046; +0,00221]): se mantiene la ventaja de 65 puntos de los ratings.',
      'Probado y NO adoptado (no superaron el protocolo, sin llegar al holdout): goles «ajustados» con un xG aproximado por tiros en el ajuste de Dixon-Coles; un combinador aprendido (pool logarítmico reajustado cada mes) en lugar del pool lineal, que mejoraba poco en ajuste y T2 pero no en T1 (intervalo que cruza el 0) y empeoraba en las ligas top; y factores de contexto (descanso, partidos acumulados, competición europea, ascenso, inicio de temporada, movimiento de cuotas), sin mejora estable en T1 ni T2.',
      'Honestidad: el holdout ya se ha mirado una vez para estas decisiones; las cifras de acierto publicadas en el resto de secciones se recalculan en cada actualización con los datos del momento.',
    ],
  };
}

/**
 * Ronda de factores del 26-nov-2026 (pre-registro en pipeline/experiments/README.md, 24 configuraciones de 6 factores,
 * dos revisiones adversariales por factor aprobado y SEGUNDA mirada al holdout). Cifras fijas, con fecha: no se recalculan.
 */
export function factorChangesSection(): ModelFile['sections'][number] {
  return {
    title: 'Cambios del modelo (26-nov-2026): factores del partido',
    body: [
      'Protocolo: la regla de adopción se escribió el 26-nov-2026 ANTES de calcular ningún resultado de los factores (pre-registro en el banco de pruebas). Ventanas: T1 (1-jun → 31-jul-2026, 215 partidos), T2 (1-ago → 15-sep, 1.142) y prev (temporadas pasadas, 1-ene → 31-may-2026, 2.636 partidos nunca evaluados antes, con la recta final de las ligas europeas y las eliminatorias UEFA). Un factor se adopta si mejora sus métricas objetivo en T2 y en prev, alguna con intervalo bootstrap por días que excluye el 0 (en T2, prev o T2+prev juntas), no empeora de forma significativa nada en T1 ni ninguna métrica principal, y pasa la comprobación de fuga. Las comparaciones son contra la producción del momento.',
      'Volumen: 6 factores (árbitro, bajas de jugadores, forma de jugadores, forma del equipo, local/visitante por equipo y lo que se juega: eliminatorias y recta final de liga), 4 configuraciones declaradas de antemano por factor, 24 en total, todas evaluadas y publicadas aquí. Cada factor que pasó la regla tuvo dos revisiones adversariales independientes (fugas, sobreajuste, robustez por competición): las seis lo aceptaron sin encontrar fugas.',
      'Adoptado 1, árbitro (tarjetas y faltas, k = 30): Δ Brier en T2 / prev: tarjetas −0,0039 / −0,0029, tarjetas por equipo −0,0023 / −0,0015, faltas −0,0037 / −0,0015 (todos con intervalo que excluye el 0; en T1, la misma dirección sin significación). Las revisiones lo ven robusto en tarjetas (mejora en 14 de 16 competiciones en T2) y frágil en faltas (en T2 casi la mitad de la ganancia es de la MLS; en prev, sin LaLiga 2 deja de ser significativa). Límite práctico: hoy no actúa en los partidos próximos porque ESPN no publica el árbitro antes del partido.',
      'Adoptado 2 y 3, bajas probables y factores del rival en las props: medido junto con el árbitro frente a la producción anterior, en T2 (29.006 pares partido-jugador) ≥ 1 tiro a puerta −0,00073, ≥ 2 tiros −0,00069, tarjeta −0,00032 y goleador −0,00003 de Brier (todos con intervalo que excluye el 0); en prev, con muy pocas líneas de jugador (empiezan el 7-may: 192 partidos), −0,00010, −0,00024 (ninguno significativo) y −0,00013 en tarjeta (significativo). Son mejoras pequeñas (entre el 0,3 y el 0,5 % del Brier de esas props). Advertencias de las revisiones: los factores de bajas se fijaron mirando T1, así que la evidencia limpia es T2; y la corrección del rival sobre todo deshace el empeoramiento de las props que trajo el cambio del 22-nov (frente al modelo anterior a esa fecha queda en ≈ 0). Las versiones de «forma» propiamente dicha, tasas ponderadas por recencia y multiplicador por los 5 últimos partidos, no pasaron (empeoraban ≥ 2 tiros de forma significativa).',
      'Holdout, SEGUNDA mirada en total (26-nov-2026, una sola vez, combinación de los tres): 16-sep-2026 en adelante, 1.812 partidos en 71 días y 42.400 pares de jugador, sin fugas. Ninguna métrica objetivo empeora (estimación puntual): tarjetas 0,2369 → 0,2297 (Δ −0,0073 [−0,0104; −0,0047]), tarjetas por equipo 0,2286 → 0,2229, faltas 0,2118 → 0,2098 (Δ −0,0020 [−0,0047; +0,0009]), ≥ 1 tiro a puerta 0,1603 → 0,1600 (Δ −0,0003 [−0,0005; −0,0001]), ≥ 2 tiros 0,1553 → 0,1551, tarjeta y goleador sin cambio apreciable.',
      'Lo que esa mirada NO demuestra: la referencia de la herramienta es el modelo de ANTES del 22-nov, así que buena parte de la mejora en tarjetas es del cambio del 22-nov, no de estos factores; la comparación contra la producción vigente en el holdout no se midió (habría sido otra mirada). Solo 250 de los 1.812 partidos tienen árbitro conocido: ahí tarjetas mejora (−0,0085 [−0,0167; −0,0021]) pero faltas empeora ligeramente (+0,0008 [−0,0067; +0,0069], n = 244), así que el factor del árbitro no queda confirmado en el holdout. Las dos partes de las props no se pueden separar. En el holdout los sancionados llevaban un factor ×0,03 para poder puntuarlos; en producción no se publican (factor 0). Aparte, los tiros por equipo empeoran +0,0025 [−0,0002; +0,0052] frente a ese modelo anterior: efecto del cambio del 22-nov (estos factores no tocan los tiros por equipo) que en muestra iba en sentido contrario; queda vigilado.',
      'NO adoptado, forma del equipo: ninguna de sus 4 configuraciones pasa (la de goles empeora el 1X2 en T2 en estimación puntual, +0,00011 de RPS; la de estadísticas empeora córners de forma significativa en prev). Hay señal solo SIN cuotas: ahí la forma medida con xG aproximado por tiros predice (coeficientes +0,23 y +0,30, estables en cada reajuste) y rendir por encima en goles tiende a corregirse; con cuotas su efecto es ≈ 0 porque el mercado ya la descuenta, y desde junio solo un 3–12 % de los partidos no tiene cuotas.',
      'NO adoptado, local/visitante por equipo: la varianza de la ventaja local entre equipos, estimada walk-forward cada semana, sale exactamente 0 desde febrero de 2026: no se distingue del ruido, y la variante es idéntica a producción. Separar más o menos las tasas de casa y fuera de cada equipo en córners, tarjetas y tiros empeora en prev: el ajuste actual se mantiene.',
      'NO adoptado, eliminatorias y recta final de liga: sin ganancia consistente. En las vueltas de eliminatoria mejora el más/menos (prev −0,0058, n = 83) pero empeoran los goles por equipo; en la recta final el 1X2 y los goles no cambian. Lo prometedor: bajar tarjetas y faltas de un equipo que ya no se juega nada mejoró ese segmento en prev (tarjetas −0,0021 a −0,0033, faltas −0,0030 a −0,0035, intervalos que excluyen el 0), pero no era una métrica objetivo pre-registrada por sí sola y el tramo de ajuste no tiene recta final de liga: necesita su propio pre-registro y confirmarse en la recta final de la primavera de 2027.',
      'Honestidad: el holdout (desde el 16-sep-2026) se ha mirado ya DOS veces (22-nov y 26-nov) y no es virgen para estas decisiones; a esa fecha no se había hecho ningún ajuste posterior con él. Desde el 3-dic-2026 el autoajuste semanal sí usa partidos de ese periodo, así que ya no sirve como prueba intacta para evaluaciones futuras (ver «Aprendizaje continuo»). Las cifras de esta sección son fijas, con fecha.',
    ],
  };
}

/** Sección «Factores del partido»: qué muestra el bloque de cada ficha y cómo distingue lo usado de lo informativo. */
export function matchFactorsSection(): ModelFile['sections'][number] {
  return {
    title: 'Factores del partido',
    body: [
      'Cada ficha de partido incluye un bloque «Factores del partido» calculado SOLO con información anterior al inicio (también en los partidos ya jugados: es lo que se sabía antes del pitido inicial): árbitro, bajas probables, rendimiento en casa y fuera, forma reciente, estado de la eliminatoria, lo que se juega cada equipo y jugadores en forma.',
      'Cada apartado lleva su marca: «usado en el modelo» cuando cambia de verdad las probabilidades publicadas de ese partido, «informativo» cuando solo da contexto. Usados: el árbitro (solo si ESPN lo ha publicado y tiene partidos previos en los datos; si no, aparece como «no publicado» y no ajusta nada), las bajas probables (cada baja dice si recorta los minutos de las props o no) y el rendimiento casa/fuera de córners, tarjetas y tiros, que ya formaba parte de las proyecciones. Informativos: forma reciente, casa/fuera en goles, estado de la eliminatoria, lo que se juega en la recta final y jugadores en forma, porque no superaron la regla de adopción (ver «Cambios del modelo (26-nov-2026)»).',
      'Lo que se juega cada equipo solo aparece en ligas a doble vuelta (sin Argentina, Liga MX ni MLS) con al menos el 75 % de la fase regular jugada, y usa rangos matemáticos de posición: un equipo ya descendido figura «sin nada en juego». La eliminatoria aparece solo si la ida está en los datos. La forma usa un xG aproximado por tiros frente a lo esperado por el Elo de los rivales.',
    ],
  };
}

/**
 * «Aprendizaje continuo»: qué se re-ajusta en cada build, el registro en vivo (liquidadas, pendientes y anuladas), la
 * regla campeón/aspirante semanal (la de la cabecera de pipeline/learning/autotune.ts, con sus enmiendas fechadas), la
 * relación con el holdout del banco, la cadencia (latido) y por qué no se puede prometer «mejorar siempre».
 * Todas las cifras salen del código (RULE, TUNABLE_PARAMS, constantes del registro) o de las sobrescrituras activas en
 * este build: ninguna cifra de una ronda concreta (las ventanas de una ronda dependen del instante en que se ejecuta;
 * el detalle de cada ronda está en learning.json, página Aprendizaje).
 */
export function learningSection(): ModelFile['sections'][number] {
  const slots = Array.from({ length: ROTATION_SLOTS }, (_, k) =>
    `turno ${k}: ${TUNABLE_PARAMS.filter((p) => p.slot === k).map((p) => p.id).join(', ')}`,
  ).join('; ');
  const counts = Array.from({ length: ROTATION_SLOTS }, (_, k) => TUNABLE_PARAMS.filter((p) => p.slot === k).length);
  const perSlot = Math.min(...counts) === Math.max(...counts) ? String(counts[0]) : `entre ${Math.min(...counts)} y ${Math.max(...counts)}`;
  // ejemplo del turno (sale del código): el lunes 30-nov-2026 es la semana ISO 49
  const exampleSlot = rotationFor(new Date(Date.UTC(2026, 10, 30))).slot;
  // límite corregido de Bonferroni con la ronda típica (m = 6): estadístico de orden por arriba (enmienda 2)
  const adjOrder = adjustedIndex(adjustedQuantile(6), RULE.reps) + 1;
  const params = TUNABLE_PARAMS.map((p) => {
    const v = paramValue(p.id);
    const tuned = Math.abs(v - p.codeDefault) > 1e-12;
    const grid = p.grid.map((g) => String(g).replace('.', ',')).join(' · ');
    // coma decimal, como el resto de la metodología (showParam escribe «0.0019»)
    const show = (x: number) => showParam(p, x).replace(/(\d)\.(\d)/g, '$1,$2');
    return `${p.label} (${p.id}, turno ${p.slot}): ${show(v)}${tuned ? ` (por defecto ${show(p.codeDefault)}, cambiado por el autoajuste)` : ' (valor por defecto)'}. Rejilla: ${grid}.`;
  });
  return {
    title: 'Aprendizaje continuo',
    body: [
      'Qué aprende el modelo en cada actualización, sin intervención: con cada resultado nuevo se re-ajustan el Elo, los Dixon-Coles de cada liga, los parámetros de empate y el modelo Elo→goles, las proyecciones de córners, tarjetas, tiros y faltas, la severidad de los árbitros, el estado de forma y las tasas de los jugadores y las recalibraciones (Platt) de los pronósticos publicados. Lo que NO cambia en cada build son los hiperparámetros (cuánto se mueve el Elo, cuánto se contraen las tasas, con qué vida media se olvidan los partidos…): de eso se encarga el autoajuste semanal descrito abajo.',
      `Registro en vivo (desde el 3-dic-2026): cada build guarda, para cada partido programado que empieza en los próximos ${LEDGER_HORIZON_DAYS} días, la predicción publicada en ese momento (1X2, goles esperados, más/menos 1,5/2,5/3,5, ambos marcan, totales de córners, tarjetas, faltas, tiros y tiros a puerta y las cuotas de la casa) junto con la versión del modelo (código + parámetros). Se actualiza en cada build hasta el inicio y se CONGELA en el momento del saque inicial: nada registrado después del inicio puede cambiarla. Al terminar se liquida con el marcador a 90 minutos (sin prórroga ni penaltis; sin estadísticas si hubo prórroga) y la liquidación no se reescribe. Solo se escribe tras un build válido y publicado (en la actualización automática, lo que anota un build solo se conserva si su despliegue en GitHub Pages sale bien) y se guarda ${LEDGER_RETENTION_DAYS} días (data-store/ledger/<AAAA-MM>.json). Un build con una fecha forzada a más de ${LEDGER_CLOCK_TOLERANCE_MS / 60_000} minutos del reloj del sistema, o anterior al último build registrado, solo lee el registro: no puede anotar «predicciones» con datos de otro momento.`,
      `Cada predicción registrada está en uno de tres estados: liquidada, pendiente (esperando su resultado) o ANULADA. Se anula, y no entra en ninguna métrica, si el partido deja de estar programado antes de empezar (aplazado, cancelado o empezado antes de la hora anunciada: se cierra una sola vez y no se liquida aunque se juegue más tarde), si se juega a más de ${LEDGER_RESCHEDULE_TOLERANCE_HOURS} horas del inicio con el que se congeló (reprogramado: se cierra al llegar el resultado), si empezó antes de la hora anunciada y la predicción se actualizó cuando ya se jugaba (el dato seguía diciendo «programado»; también se cierra al llegar el resultado) o si ${LEDGER_VOID_AFTER_DAYS} días después del inicio sigue sin resultado (esto último se decide al publicar: si el resultado llega después, se liquida con normalidad).`,
      `La página Aprendizaje separa siempre dos series que nunca se mezclan: «en vivo» (predicciones registradas antes del partido, la única prueba real) y «reconstruido» (backtest walk-forward, que recalcula el pasado con el código de hoy). Las dos se puntúan con el resultado a 90 minutos. La semana en curso aparece marcada «en curso» y solo incluye los partidos jugados hasta esa actualización. La tendencia compara los últimos ${TREND_WINDOW_DAYS} días con los ${TREND_WINDOW_DAYS} anteriores en RPS y en RPS del modelo menos RPS del mercado en los mismos partidos (corrige semanas con más sorpresas), con IC 95 % bootstrap por días (${n0(TREND_REPS)} réplicas). Con menos de ${TREND_MIN_N} partidos liquidados por ventana dice «sin datos»; si el intervalo cruza el 0, «sin cambio claro».`,
      `Autoajuste semanal campeón/aspirante (regla pre-registrada el 3-dic-2026 antes de ejecutar ninguna ronda, con dos enmiendas fechadas; texto completo en la cabecera de pipeline/learning/autotune.ts): 1) Cuándo: hay ronda si la última tiene ${RULE.periodDays} días o más; si no, no se toca nada. 2) Ventanas (partidos terminados con resultado a 90' y predicción walk-forward): selección = [ahora − ${RULE.selectFromDays} d, ahora − ${RULE.selectToDays} d); fresca = [máx(ahora − ${RULE.freshDays} d, instante de la ronda anterior), ahora), con «ahora» = el instante en que se ejecuta la ronda. La fresca de una ronda nunca la ha visto ninguna ronda anterior: las ventanas frescas son disjuntas entre rondas y de la selección de su ronda. 3) Qué se prueba: rotación fija de ${ROTATION_SLOTS} turnos, ${perSlot} parámetros por ronda. Turno = número de semanas completas desde el lunes 29-dic-2025 (00:00 UTC), módulo ${ROTATION_SLOTS}; la cuenta no se reinicia con el año, así que cada parámetro se revisa exactamente una vez cada ${ROTATION_SLOTS} semanas (en 2026 equivale a la semana ISO − 1: la semana del lunes 30-nov-2026, semana ISO 49, es del turno ${exampleSlot}). Para cada parámetro, sus DOS vecinos en la rejilla del valor campeón (uno en los extremos). Campeón = producción con las sobrescrituras vigentes; aspirante = campeón con ese único parámetro cambiado, con el mismo código que el build. 4) Medida: Δ = pérdida del aspirante − pérdida del campeón (negativo = mejora) en las métricas objetivo del parámetro (media de sus Δ; solo en su segmento si lo tiene: «árbitro conocido» en los del árbitro y, desde la enmienda 2, «sin línea de goles de la casa, fuera de copas» en totals.s), con IC 95 % bootstrap remuestreando días completos (${n0(RULE.reps)} réplicas, semilla fija), en las dos ventanas.`,
      `5) Decisión de cada aspirante, en este orden: «sin datos» si la selección tiene menos de ${RULE.minSelectN} partidos con dato de sus métricas objetivo o la fresca menos de ${RULE.minFreshN}; «rechazado» si el IC de la selección no queda entero por debajo de 0; «rechazado» (enmienda 1, por comparaciones múltiples) si el límite corregido no queda por debajo de 0: el cuantil 1 − ${d(RULE.familyAlpha, 3)}/m del mismo bootstrap de la selección, con m = aspirantes probados en la ronda (Bonferroni), tomado con el estadístico de orden por arriba (enmienda 2: con ${n0(RULE.reps)} réplicas y 6 aspirantes, la réplica ${adjOrder}.ª de las ordenadas, el ${pc(adjOrder / RULE.reps, 1)}); «rechazado» si en la fresca Δ > 0; «rechazado» si alguna métrica principal del banco (1X2, goles, estadísticas y jugadores, toda la ventana) es significativamente PEOR (IC bajo > 0) en la selección o en la fresca; «adoptado» en otro caso. Como mucho UN cambio por ronda (enmienda 2; antes, uno por parámetro): entre todos los aspirantes de la ronda que pasan todas las comprobaciones se adopta el de Δ de selección más negativo y los demás quedan «rechazado». 6) Registro: cada ronda, también sin adopciones o «sin datos», se añade a data-store/learning/tuning-log.json. La página Aprendizaje publica las últimas ${LEARNING_ROUNDS} rondas con cada aspirante, su Δ y el motivo de la decisión; el registro completo se guarda con los datos del proyecto (no se publica entero). Cada adopción entra en el historial de data-store/learning/params.json (la página publica los últimos 50 cambios) y es el campeón desde el siguiente build. Todo es determinista con los mismos datos y la misma fecha.`,
      `Enmiendas (la regla original no se borra; cada cambio se añade con fecha y motivo): 1) 3-dic-2026, escrita después de ver una primera ejecución local de la ronda r-2026-12-03, que no adoptó nada: añade la corrección por comparaciones múltiples del punto 5. En una simulación placebo con datos reales (efecto verdadero nulo), sin ella ≈ 4–9 % de las rondas adoptaban algo por azar, y con ella ≈ 1–3 %. Solo hace la regla más estricta; la ronda r-2026-12-03 que guardó la actualización automática (el mismo día, más tarde y con el mismo identificador) ya se rigió por ella. 2) 3-dic-2026, tras la revisión del sistema desplegado, aplicable desde la ronda siguiente a r-2026-12-03: como mucho un cambio por ronda (parámetros distintos de un mismo turno mueven las mismas predicciones y su combinación nunca se evaluaba); el límite corregido se toma con el estadístico de orden por arriba, el ${pc(adjOrder / RULE.reps, 1)} publicado (antes se tomaba la réplica anterior, algo más permisiva); totals.s se mide solo en los partidos donde actúa; y se aclara la cuenta del turno del punto 3 (el código no cambió).`,
      `Parámetros ajustables: ${TUNABLE_PARAMS.length}, en ${ROTATION_SLOTS} turnos (${slots}). Debajo, el valor vigente en este build y su rejilla permitida (en players.rateHalfLifeDays, 0 = sin ponderar). Si params.json trae un valor fuera de la rejilla, el build lo ignora con un aviso y el autoajuste no hace ninguna ronda hasta que se revise el archivo; un identificador que ya no está en el registro solo da un aviso.`,
      ...params,
      `Por qué no se puede prometer «mejorar siempre»: el fútbol tiene mucho azar y una semana con más sorpresas empeora cualquier modelo; además, si se probaran muchos cambios y se quedara el que mejor sale, alguno «mejoraría» por pura suerte (sobreajuste). Por eso: rejillas acotadas y fijadas de antemano (solo se mueve un paso a un vecino), un solo parámetro por aspirante y un solo cambio por ronda, pocos parámetros por semana gracias a la rotación, exigencia de un IC entero por debajo de 0 corregido por el número de aspirantes de la ronda y confirmación en una ventana fresca disjunta que ninguna ronda ha visto, veto si cualquier métrica principal empeora y publicación de cada ronda (las últimas ${LEARNING_ROUNDS}), también de las que no cambian nada. Lo normal es que muchas rondas no cambien nada: eso es el sistema funcionando, no un fallo. El detalle de cada ronda (ventanas, partidos y cada aspirante con su Δ, su intervalo y el motivo de la decisión) está en la página Aprendizaje.`,
      'Relación con el holdout del banco de pruebas: las ventanas del autoajuste caen dentro del periodo del holdout (partidos desde el 16-sep-2026), así que cada ronda ve cómo rinden sus aspirantes en partidos de ese periodo y, si adopta algo, el modelo queda ajustado en parte con ellos. Las dos miradas al holdout del 22 y el 26-nov-2026 siguen valiendo como resultados con fecha, pero desde el 3-dic-2026 ese holdout ya no sirve como prueba intacta para evaluaciones futuras.',
      'Cadencia de actualización: el objetivo es actualizar datos y predicciones aproximadamente cada hora. GitHub entrega muy pocas de las ejecuciones programadas de este proyecto (unas 2 al día, fuera cual fuera el horario; el 3-dic-2026, con una programada cada 10 minutos, ninguna en 2,5 horas), así que la cadencia la marca un «latido»: un workflow que vigila la web publicada, lanza la actualización cuando la publicación tiene 60 minutos (si no hay otra en marcha y la última se lanzó hace al menos 30 minutos) y, al terminar, se vuelve a lanzar a sí mismo y comprueba que el siguiente ha arrancado. Si esa cadena se rompe, la vuelve a lanzar la siguiente actualización que llegue por otra vía (un cambio publicado, una ejecución manual o una programada). Las ejecuciones programadas quedan solo como respaldo, cada 2 horas. Tras fallos seguidos, la actualización espera cada vez más antes de volver a intentarlo (30 min, 1 h, 2 h, 4 h y como mucho 6 h). La antigüedad real del último build se comprueba con el campo generatedAt de data/meta.json y la página Aprendizaje muestra los builds recientes y el hueco mediano y máximo entre ellos. El autoajuste se comprueba al terminar cada build publicado (después del despliegue) y solo actúa cuando le toca (una vez por semana): lo que adopte se aplica desde la siguiente actualización.',
    ],
  };
}

export function methodologySections(i: MethodologyInput): ModelFile['sections'] {
  const { ctx } = i;
  const s = ctx.suite;
  const dcs = [...s.dcModels.values()];
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const rho = avg(dcs.map((m) => m.rho));
  const homeAdv = avg(dcs.map((m) => m.homeAdv));
  const finished = s.eloBuild.samples.length;
  const halfLife = Math.round(Math.log(2) / modelParam('dc.xi', MODEL.dcXi));
  const bt = i.backtest;
  const sections: ModelFile['sections'] = [];

  sections.push({
    title: 'Fuentes de datos',
    body: [
      'Todos los datos proceden de la API pública de ESPN (sin clave): calendarios y resultados, clasificaciones, estadísticas de equipo por partido (tiros, tiros a puerta, córners, faltas, tarjetas, fueras de juego, posesión, paradas, pases), estadísticas individuales de cada jugador, eventos (goles, tarjetas, cambios), árbitro principal y cuotas de DraftKings.',
      'Árbitros (desde el 26-nov-2026): se leen del resumen del partido y del endpoint de oficiales de ESPN. A 26-nov-2026 hay árbitro en 12.715 de los 17.294 partidos del almacén (740 árbitros distintos), casi todos los terminados entre enero de 2025 y el 20 de septiembre de 2026; desde octubre de 2026 ESPN prácticamente no lo publica (2 de 925 partidos en octubre, ninguno en noviembre) y NUNCA lo da antes del partido en los programados. La descarga vuelve a consultarlo en cada ejecución para los partidos de las próximas 72 horas; mientras no aparezca, el ajuste por árbitro no actúa (ver «Factores del partido»).',
      `En este cálculo se han usado ${n0(finished)} partidos terminados de ${i.competitions} competiciones, ${n0(i.teams)} equipos con ficha y ${n0(i.players)} jugadores con minutos esta temporada. Se publican los partidos de los próximos ${UPCOMING_DAYS} días.`,
      'El pipeline se ejecuta aproximadamente cada hora (ver «Cadencia de actualización» en «Aprendizaje continuo»): descarga los datos nuevos, re-ajusta todos los modelos y vuelve a publicar los JSON estáticos que lee la web. Los marcadores en vivo se consultan directamente desde el navegador.',
      'Limitaciones: ESPN no publica saques de banda ni saques de puerta, no hay xG basado en ocasiones (donde se muestra «xG» se trata de los goles esperados del modelo, λ) y no se modelan alineaciones confirmadas ni lesiones; las sanciones solo de forma aproximada (una roja en el último partido de la misma competición deja al jugador fuera de las props; no se conocen recursos ni ciclos de amarillas).',
    ],
  });

  sections.push({
    title: 'Elo global',
    body: [
      'Un único rating Elo para todos los equipos de todas las competiciones, actualizado en orden cronológico: los partidos continentales e internacionales conectan la fuerza relativa entre ligas.',
      `Estilo World Football Elo: ΔR = K·G·(W − We), con K = ${esNum(modelParam('elo.k', MODEL.eloK))} (×1,2 en competiciones continentales y ×0,9 en copas), ventaja de campo de ${esNum(modelParam('elo.homeAdv', MODEL.eloHomeAdv))} puntos y multiplicador por diferencia de goles G (1 con uno o ninguno, 1,5 con dos y (11 + dif)/8 con tres o más).`,
      `Los equipos nuevos arrancan en ${MODEL.eloInit} + (tier − 5)·${MODEL.eloTierOffset} según el nivel de su liga doméstica; los recién ascendidos parten algo por debajo de la media de su liga. Los que solo aparecen en copas (categorías no cubiertas, incluso amateurs) arrancan con tier ${d(MODEL.cupOnlyTier, 0)} (${Math.round(MODEL.eloInit + (MODEL.cupOnlyTier - 5) * MODEL.eloTierOffset)} puntos)${Object.keys(CUP_ONLY_TIER).length ? `, y aún más abajo en las copas con rondas de clubes regionales (${Object.entries(CUP_ONLY_TIER).map(([id, t]) => `${ctx.compNames.get(id) ?? id}: ${Math.round(MODEL.eloInit + (t - 5) * MODEL.eloTierOffset)}`).join(', ')})` : ''}.`,
      'Las selecciones nacionales (Nations League) tienen su propio Elo y su propio ranking: el ranking Elo global se calcula solo entre clubes.',
      `El empate se modela explícitamente: P(empate) = base·exp(−(dif/escala)²), con base = ${d(s.eloBuild.drawParams.drawBase, 3)} y escala = ${Math.round(s.eloBuild.drawParams.drawScale)} ajustados por máxima verosimilitud.`,
    ],
  });

  sections.push({
    title: 'Dixon-Coles con decaimiento temporal',
    body: [
      'Modelo de Poisson bivariante de goles por liga: λ_local = base·ataque_local·defensa_visitante·ventaja_local y λ_visitante = base·ataque_visitante·defensa_local (ataque y defensa multiplicativos, 1 = media de la liga; defensa > 1 = encaja más).',
      `Corrección de Dixon-Coles para los marcadores bajos (0-0, 1-0, 0-1, 1-1) mediante el parámetro ρ ∈ [−0,2; 0,2]; en las ${dcs.length} ligas ajustadas ρ medio = ${d(rho, 3)} y la ventaja local media multiplica los goles del local por ${d(homeAdv)}.`,
      `Ponderación temporal w = exp(−ξ·días) con ξ = ${esNum(modelParam('dc.xi', MODEL.dcXi))} (vida media ≈ ${halfLife} días) sobre una ventana de ${MODEL.dcWindowDays} días, y regularización hacia la media de la liga para equipos con pocos partidos.`,
      `En copas y competiciones continentales, si ambos equipos comparten liga doméstica se usa su Dixon-Coles; si no, un modelo Elo→goles: supremacía = ${d(s.eloGoal.a, 3)} goles por cada 100 puntos Elo y total = media de goles de sus ligas × estilo de cada equipo (+${d(s.eloGoal.c, 3)}·(dif/100)²), calibrado con ${n0(s.eloGoal.n)} partidos. Esta parte pesa el ${pc(ELO_GOAL_WEIGHT_FACTOR)} del peso de Dixon-Coles en el ensamble.`,
    ],
  });

  sections.push({
    title: 'Mercado sin margen (método de Shin)',
    body: [
      'Las cuotas americanas de ESPN (DraftKings u otro proveedor) se convierten a decimales y se mide el margen de la casa: overround = Σ 1/cuota − 1.',
      'Para obtener la probabilidad que realmente descuenta el mercado se elimina el margen con el método de Shin, que modela la presencia de apostadores informados y corrige el sesgo favorito/no favorito mejor que el reparto proporcional.',
      'En los partidos ya jugados se usan las cuotas de cierre, que son la referencia más exigente para evaluar un modelo.',
    ],
  });

  sections.push({
    title: 'Ensamble y recalibración de λ',
    body: [
      `La probabilidad final 1X2 es un pool lineal. Con cuotas: Dixon-Coles ${pc(MODEL.wDixonColes)}, Elo ${pc(MODEL.wElo)} y mercado sin margen ${pc(MODEL.wMarket)}. Sin cuotas: Dixon-Coles ${pc(MODEL.wDixonColesNoMarket)} y Elo ${pc(MODEL.wEloNoMarket)}. Los dos juegos de pesos se eligen por separado con una rejilla sobre el backtest walk-forward (menor RPS).`,
      `El peso del mercado está limitado al ${pc(MODEL.wMarket)}: el backtest usa cuotas de cierre, más precisas que las cuotas previas con las que se predicen los partidos próximos, y copiar el mercado no aportaría una opinión propia. Si un equipo tiene menos de ${LOW_DATA_GAMES} partidos en el Elo (recién llegado, equipo de copa) y hay cuotas, el peso de Dixon-Coles y Elo baja de forma lineal a favor del mercado.`,
      'Después se recalibran los goles esperados: se buscan los (λ_local, λ_visitante) cuya matriz de Dixon-Coles reproduce el 1X2 del ensamble y la probabilidad de más de 2,5 goles (mezcla del modelo y de la línea de goles de la casa). Así todos los mercados derivados son coherentes con la probabilidad final.',
      `Partidos SIN línea de goles de la casa y fuera de las copas nacionales (desde el 22-nov-2026): el total de goles esperado se contrae hacia la media de la competición, T' = L + ${d(modelParam('totals.s', MODEL.totalShrink.s), 1)}·(T − L), manteniendo el 1X2. L son los goles por partido de la competición en los últimos ${MODEL.totalShrink.windowDays} días (vida media ${MODEL.totalShrink.halfLifeDays} días, ${MODEL.totalShrink.priorN} partidos ficticios hacia ${d(MODEL.totalShrink.globalTotal, 1)}), solo con partidos que empezaron antes. Motivo: sin mercado, los totales de Dixon-Coles estaban demasiado dispersos (donde predecía 1,78 goles hubo 2,12; donde 3,25, hubo 2,85). Las copas se excluyen porque contraerlas empeoraba (totales extremos reales en cruces entre categorías).`,
      'La confianza (0–1) combina el acuerdo entre fuentes (divergencia de Jensen-Shannon) y el volumen de datos de ambos equipos.',
    ],
  });

  sections.push({
    title: 'Mercados derivados de la matriz de marcadores',
    body: [
      `A partir de la matriz de marcadores (0–${MODEL.maxGoals} goles por equipo en la web; 0–10 en el cálculo) se obtienen de forma exacta: 1X2, doble oportunidad, empate no apuesta, más/menos 0,5–5,5, goles por equipo, goles exactos, par/impar, ambos marcan (y combinado con el resultado), hándicap asiático (−2,5 a +2,5 cada 0,25) y europeo, marcador exacto, margen de victoria, portería a cero, gana sin encajar y primer equipo en marcar.`,
      'Mitades: la primera parte usa el 45 % de los goles esperados y la segunda el 55 % (1X2 al descanso, más/menos por mitad y descanso/final).',
      'Cada selección muestra probabilidad, cuota justa (1/p), cuota de mercado cuando existe y valor esperado EV = p·cuota − 1.',
    ],
  });

  sections.push({
    title: 'Córners, tarjetas, tiros y faltas: binomial negativa',
    body: [
      'Para córners, tarjetas, tiros, tiros a puerta, faltas y fueras de juego se estima la media de cada equipo cruzando lo que genera (en casa o fuera) con lo que concede su rival, relativo a la media de la competición.',
      `Las tasas se contraen hacia la media con ${esNum(modelParam('stats.priorN', STAT_PRIOR_N))} partidos ficticios (shrinkage empírico-bayesiano) y los partidos se ponderan por antigüedad (vida media de ${esNum(modelParam('stats.halfLifeDays', HALF_LIFE_DAYS))} días). La contracción es más fuerte desde el 22-nov-2026 (antes 6 partidos ficticios, demasiado débil): en el holdout del 16-sep al 21-nov (1.713 partidos, mirado una sola vez) el Brier de córners bajó de 0,2463 a 0,2400 y el de tarjetas de 0,2372 a 0,2295.`,
      `Árbitro designado (desde el 26-nov-2026): si se conoce antes del partido, las medias de tarjetas y faltas de los dos equipos se multiplican por su severidad, R = (observado + k·ē) / (esperado + k·ē) en sus partidos terminados ANTERIORES (todas las competiciones; esperado = media de la competición y temporada de cada uno), contraída hacia 1 con k = ${esNum(refereeOptions().kCards)} partidos ficticios en tarjetas y ${esNum(refereeOptions().kFouls)} en faltas. El 90 % central de los multiplicadores va de 0,90 a 1,10 en tarjetas y de 0,95 a 1,045 en faltas: es un ajuste pequeño. Hoy ESPN no publica el árbitro antes del partido, así que en los partidos próximos el multiplicador es 1 (sin cambio).`,
      'Estas variables están sobredispersas (varianza mayor que la media), así que se modelan con una binomial negativa cuya dispersión se estima por el método de momentos sobre los residuos. El total sale de convolucionar las dos distribuciones: líneas de más/menos, total exacto y quién tendrá más.',
    ],
  });

  sections.push({
    title: 'Jugadores: estado de forma y props',
    body: [
      'Nota de partido 0–10 transparente: parte de 6,0 y suma goles (+1,2), asistencias (+0,8), tiros a puerta (+0,3) y tiros (+0,1), y resta tarjetas y autogoles; los porteros suman paradas y portería a cero. El índice de forma (0–100) es una media exponencial de las notas en los 5 últimos partidos del equipo (0 si no jugó) más un bonus por minutos.',
      'Props por partido: minutos esperados (media exponencial de los últimos partidos) y probabilidad de marcar, asistir, marcar o asistir, ≥1 y ≥2 tiros, ≥1 y ≥2 tiros a puerta, ver tarjeta y cometer ≥2 faltas.',
      'Las tasas por 90 minutos se contraen hacia la media de su posición; los goles, además, hacia un xG aproximado a partir de tiros y tiros a puerta. Se escalan con los goles esperados del equipo en ese partido y con lo que concede el rival (tiros, tiros a puerta, tarjetas y faltas proyectados).',
      `Factores del rival (desde el 26-nov-2026): en las props de tiros, tiros a puerta y tarjeta el nivel «a favor» del propio equipo se contrae con ${esNum(propsOppShrink().forN)} partidos ficticios y lo que concede el rival con ${esNum(propsOppShrink().agN)}. Las tasas del jugador ya llevan el nivel de su equipo; con ${esNum(propsOppShrink().agN)} en los dos lados ese nivel se contraía dos veces y las props empeoraron tras el cambio del 22-nov. Las proyecciones de equipo publicadas no cambian.`,
      `Bajas probables (desde el 26-nov-2026; sin alineaciones ni partes médicos, solo con partidos y líneas de jugador anteriores): un jugador expulsado en el último partido de su equipo en la MISMA competición se da por sancionado y no se publica en las props; un habitual (≥ ${pc(MODEL.availability.regularShare)} de los minutos en los ${MODEL.availability.regularGames} últimos partidos del equipo) que no jugó los 2 últimos tiene sus minutos esperados × ${d(MODEL.availability.minutesFactor.miss2)}, y si solo faltó al último y era de la misma competición, × ${d(MODEL.availability.minutesFactor.miss1s, 1)} (si era de otra competición se trata como rotación: sin cambio). Factores fijados con una exploración descriptiva de junio–julio de 2026 (T1, que queda dentro de muestra para este factor): en T1 un expulsado jugó el partido siguiente 0 de 35 veces y un habitual que faltó a los 2 últimos jugó el 23,5 % (n = 34).`,
    ],
  });

  sections.push({
    title: 'Simulación Monte Carlo de temporada',
    body: [
      `Se simulan ${n0(MODEL.simIterations)} veces los partidos pendientes con goles de Poisson usando los goles esperados del modelo para cada cruce, partiendo de la clasificación actual (desempates: puntos, diferencia de goles, goles a favor y sorteo).`,
      'Resultado: puntos esperados, posición esperada, distribución completa de posiciones y probabilidad de cada zona (campeón, Champions, descenso, top 8...).',
      'Se usa el calendario real: en las temporadas que terminan el año siguiente (ligas europeas, fase de liga UEFA) también se descargan los partidos de enero a mayo. Solo si la fuente aún no los publica, en las ligas a doble vuelta se añaden los cruces que faltan y en la fase de liga UEFA se completan emparejamientos sintéticos hasta el número de partidos del formato.',
    ],
  });

  const btLine = bt
    ? `Backtest de la temporada actual: ${n0(bt.matches)} partidos; RPS ${d(bt.model.rps, 4)} (Elo ${bt.elo ? d(bt.elo.rps, 4) : '—'}, Dixon-Coles ${bt.dixonColes ? d(bt.dixonColes.rps, 4) : '—'}, frecuencias de la liga ${d(bt.baseline.rps, 4)}${bt.market ? `, mercado ${d(bt.market.rps, 4)} en ${n0(bt.marketMatches ?? 0)} partidos con cuotas${bt.modelOnMarket ? `, donde el modelo da ${d(bt.modelOnMarket.rps, 4)}` : ''}` : ''}); acierto ${pc(bt.model.accuracy, 1)}.`
    : 'Aún no hay suficientes partidos terminados para un backtest.';
  sections.push({
    title: 'Backtest walk-forward y métricas',
    body: [
      'Cada partido terminado de la temporada actual se predice solo con la información disponible antes de jugarse: Elo previo al partido, Dixon-Coles re-ajustado cada semana con los partidos anteriores (más las cuotas de cierre cuando existen) y, para cada competición, los parámetros de empate del Elo, el modelo Elo→goles y las medias de goles ajustados solo con partidos anteriores al inicio de su temporada.',
      'Métricas: Brier multiclase (suma de errores cuadráticos de las 3 probabilidades), log-loss, RPS (Ranked Probability Score, la métrica de referencia para 1X2 porque respeta el orden local-empate-visitante) y porcentaje de acierto del resultado más probable. Menor es mejor salvo el acierto.',
      'La calibración agrupa las probabilidades en tramos del 10 %: un modelo bien calibrado acierta el 40 % de las veces cuando dice 40 %. También se evalúan más/menos 2,5 y ambos marcan, y se simula el ROI de apostar 1 unidad a la selección 1X2 de mayor valor contra las cuotas de cierre.',
      btLine,
    ],
  });

  sections.push(learningSection());
  sections.push(modelChangesSection());
  sections.push(factorChangesSection());
  sections.push(matchFactorsSection());
  sections.push(confidenceSection(i.confidence, bt));
  if (i.daily) sections.push(dailySection(i.daily, i.dailyFamilies));
  if (i.longshots) sections.push(longshotSection(i.longshots));
  if (i.combo6) sections.push(combo6Section(i.combo6));

  sections.push({
    title: 'Calidad de los datos',
    body: [
      'Cada respuesta de ESPN se comprueba antes de usarla (tamaño máximo, tipo JSON, estructura) y cada partido, jugador o fila de clasificación se normaliza por separado: un registro dañado se descarta sin afectar al resto. Los textos se limpian, los logos solo se aceptan desde el CDN de ESPN por https y los números imposibles (marcadores, porcentajes, estadísticas) se descartan.',
      'El almacén de datos se guarda de forma atómica con copia de seguridad; si un archivo apareciera dañado, se recupera la copia anterior.',
      'Antes de publicar, todos los JSON se validan contra el contrato de datos y contra umbrales de cordura (número de competiciones con datos, partidos analizados, partidos en portada). Si algo falla no se publica nada y la web sigue mostrando la última versión buena.',
    ],
  });

  sections.push({
    title: 'Apuestas de valor y criterio de Kelly fraccional',
    body: [
      `Una selección es de valor cuando EV = p·cuota − 1 ≥ ${pc(MODEL.minEv)}, la probabilidad del modelo es al menos del ${pc(MODEL.minProb)} y la cuota no supera ${esNum(MODEL.maxOdds)}. Se descartan los EV superiores al ${pc(MAX_EV)} (casi siempre información que el modelo no tiene o una cuota mal capturada) y los cruces sin Dixon-Coles.`,
      `El stake sugerido usa el criterio de Kelly f = (p·cuota − 1)/(cuota − 1) en versión fraccional (${esNum(MODEL.kellyFraction)} de Kelly) con un tope del ${pc(MODEL.kellyCap)} del bankroll, para reducir la varianza y el impacto de los errores del modelo.`,
      `Cada selección lleva edge (p − 1/cuota), cuota justa y una confianza alta/media/baja. Hoy hay ${n0(i.valueBets)} selecciones de valor en los próximos ${UPCOMING_DAYS} días.`,
    ],
  });

  sections.push({
    title: 'Juego responsable (+18)',
    body: [
      'FutStat Lab es una herramienta de análisis estadístico con fines informativos y educativos. No es una casa de apuestas ni un servicio de pronósticos, y ninguna probabilidad garantiza un resultado.',
      'Incluso con valor esperado positivo se pierde con frecuencia: la varianza es enorme y las casas ajustan sus cuotas con información que el modelo no tiene. Las cuotas de cierre suelen ser más precisas que cualquier modelo público.',
      'Si apuestas, hazlo solo si eres mayor de edad, con dinero que puedas permitirte perder y con límites de tiempo y gasto. Si el juego deja de ser un entretenimiento, pide ayuda: en España, jugarbien.es (Ministerio de Consumo) y la Federación Española de Jugadores de Azar Rehabilitados (FEJAR, 900 200 225).',
    ],
  });

  return sections;
}

/**
 * Parámetros publicados (tabla «Configuración actual» de /modelo): MODEL con el valor que DE VERDAD usa este build en
 * los parámetros del autoajuste semanal (modelParam: las sobrescrituras de data-store/learning/params.json), más los
 * ajustables que no viven en MODEL (con su id) y los valores ajustados en este build (empates, Elo→goles…). Un
 * parámetro cambiado por el autoajuste se publica como texto «valor (por defecto X, cambiado por el autoajuste)».
 */
export function modelParameters(ctx: BuildContext): Record<string, number | string> {
  const s = ctx.suite;
  const out: Record<string, number | string> = {};
  // parámetros compuestos (ventaja local por grupo, contracción del total, árbitro, bajas…): una clave plana por campo,
  // también en varios niveles (availability.minutesFactor.susp)
  const flat = (prefix: string, v: unknown) => {
    if (v && typeof v === 'object') for (const [sk, sv] of Object.entries(v)) flat(`${prefix}.${sk}`, sv);
    else out[prefix] = v as number;
  };
  for (const [k, v] of Object.entries(MODEL)) flat(k, v);
  // ajustables (pipeline/learning/params.ts): el valor activo, marcado si lo cambió el autoajuste
  const es = (v: number) => String(v).replace('.', ',');
  for (const p of TUNABLE_PARAMS) {
    const v = paramValue(p.id);
    out[p.modelKey ?? p.id] = Math.abs(v - p.codeDefault) > 1e-12 ? `${es(v)} (por defecto ${es(p.codeDefault)}, cambiado por el autoajuste)` : v;
  }
  out.eloDrawBase = Math.round(s.eloBuild.drawParams.drawBase * 1000) / 1000;
  out.eloDrawScale = Math.round(s.eloBuild.drawParams.drawScale);
  out.eloGoalSupremacyPer100 = Math.round(s.eloGoal.a * 1000) / 1000;
  out.eloGoalTotalQuad = Math.round(s.eloGoal.c * 1000) / 1000;
  out.maxEv = MAX_EV;
  out.dixonColesLeagues = s.dcModels.size;
  out.refDate = ctx.refDate;
  return out;
}
