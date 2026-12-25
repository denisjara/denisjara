/**
 * Registro PRE-REGISTRADO de los parámetros ajustables del modelo (autoajuste semanal campeón/aspirante,
 * pipeline/learning/autotune.ts) y carga de las sobrescrituras de producción
 * (data-store/learning/params.json).
 *
 * Cada parámetro tiene: identificador, etiqueta en español, valor del código, rejilla cerrada y ordenada de valores
 * permitidos (los aspirantes son los dos vecinos del valor campeón EN LA REJILLA), métricas objetivo del banco (su Δ es
 * la media de los Δ de esas métricas), segmento donde actúa (si solo actúa en una parte de los partidos), qué partes de
 * la predicción cambia (las demás se reutilizan del campeón al evaluar) y la ronda de la rotación semanal en que se
 * revisa. El núcleo lee cada uno con `modelParam(id, valorDelCódigo)` (overrides.ts): sin params.json la salida es la
 * de siempre, byte a byte.
 *
 * Evaluación de un aspirante: producción con las sobrescrituras del campeón + el valor del aspirante (el mismo camino
 * de código que usará el build si se adopta). No se expresa con ganchos de variante porque algunos parámetros también
 * llegan a sitios que los ganchos no alcanzan (p. ej. stats.priorN y stats.halfLifeDays entran en los factores del
 * rival de las props, analytics/playerFactors.ts); `benchHook` documenta el gancho del banco más parecido para quien
 * quiera explorarlo a mano con scripts/eval-model.ts.
 */
import fs from 'node:fs';
import path from 'node:path';
import { MODEL, STORE_DIR } from '../config';
import { HALF_LIFE_DAYS, LEAGUE_PRIOR_N, PRIOR_N } from '../analytics/projections';
import type { MainKey } from '../experiments/bench';
import { modelParam, setActiveOverrides } from './overrides';
import { LEARNING_PARAM_ID_RE } from '../../src/types/data';

/** Partes de la predicción que cambia un parámetro (las demás se reutilizan del campeón al evaluar un aspirante). */
export interface ParamAffects {
  /** Elo y modelos actuales (ModelSuite) */
  ratings: boolean;
  /** Dixon-Coles walk-forward */
  dc: boolean;
  /** proyecciones de córners, tarjetas, faltas, tiros y tiros a puerta */
  stats: boolean;
  /** props de jugadores (además se recalculan siempre que cambien los λ del partido) */
  players: boolean;
}

export interface TunableParam {
  id: string;
  /** etiqueta corta en español (página Aprendizaje) */
  label: string;
  /** qué hace, en español */
  description: string;
  /** valor del código (sin sobrescritura) */
  codeDefault: number;
  /** valores permitidos, ORDENADOS; los aspirantes son los vecinos del campeón por posición */
  grid: readonly number[];
  /** métricas objetivo del banco (Δ objetivo = media de sus Δ por réplica bootstrap) */
  target: readonly MainKey[];
  /** segmento del banco (SEGMENTS de bench.ts) donde actúa: objetivo y n se miden solo en él */
  segment?: string;
  /**
   * clave de la tabla de parámetros de model.json (MODEL aplanado, publish/methodology.ts → modelParameters) cuando el
   * valor del código vive en MODEL; sin ella, la fila se publica con el id
   */
  modelKey?: string;
  affects: ParamAffects;
  /** gancho del banco más parecido (documentación) */
  benchHook: string;
  /** ronda de la rotación semanal (0..ROTATION_SLOTS-1) */
  slot: number;
  /** cómo se muestra un valor (por defecto, el número) */
  show?: (v: number) => string;
}

const STATS: ParamAffects = { ratings: false, dc: false, stats: true, players: true };
const PROPS: ParamAffects = { ratings: false, dc: false, stats: false, players: true };
const STAT_TARGET = ['corners', 'cards', 'fouls', 'shots', 'sot'] as const satisfies readonly MainKey[];
const PROP_TARGET = ['pScorer', 'pSot1', 'pShots2', 'pCard'] as const satisfies readonly MainKey[];

/** Rondas de la rotación: cada parámetro se revisa una semana de cada ROTATION_SLOTS (≈ una vez al mes). */
export const ROTATION_SLOTS = 4;

/**
 * Registro. Pre-registrado el 2026-12-03, antes de ejecutar ninguna ronda. Cambiarlo (añadir parámetros, ampliar una
 * rejilla, cambiar un objetivo) es una decisión de diseño que se anota en el historial del repositorio, nunca algo que
 * haga el autoajuste.
 *
 * Enmiendas del registro (con fecha; la regla de decisión y sus enmiendas están en la cabecera de autotune.ts):
 *  - 2026-12-03 (enmienda 2 de autotune.ts, punto c): totals.s se mide solo en el segmento «sin-linea-goles» (partidos
 *    sin línea de goles de la casa y fuera de las copas nacionales), el único donde actúa (analytics/totals.ts,
 *    productionTotalFactor). Antes no tenía segmento y su n contaba todos los partidos. `modelKey` (2026-12-03) solo
 *    dice dónde se publica cada valor en la tabla de parámetros: no cambia ninguna decisión.
 */
export const TUNABLE_PARAMS: readonly TunableParam[] = [
  {
    id: 'elo.k',
    label: 'Elo: factor K',
    description: 'Cuánto se mueve el rating Elo tras cada partido (K de World Football Elo).',
    codeDefault: MODEL.eloK,
    modelKey: 'eloK',
    grid: [10, 12, 15, 18, 20, 23, 26, 30, 35],
    target: ['rps'],
    affects: { ratings: true, dc: false, stats: false, players: true },
    benchHook: 'elo.k',
    slot: 0,
  },
  {
    id: 'stats.priorN',
    label: 'Estadísticas: contracción de las tasas de equipo',
    description: 'Partidos ficticios con que las tasas de córners, tarjetas, faltas y tiros de cada equipo se contraen hacia la media.',
    codeDefault: PRIOR_N,
    grid: [15, 20, 25, 32, 40, 50, 63, 80, 100],
    target: STAT_TARGET,
    affects: STATS,
    benchHook: 'stats.priorN (no llega a los factores del rival de las props)',
    slot: 0,
  },
  {
    id: 'referee.kCards',
    label: 'Árbitro: contracción en tarjetas',
    description: 'Partidos ficticios con que la severidad del árbitro en tarjetas se contrae hacia 1 (solo con árbitro conocido).',
    codeDefault: MODEL.referee.kCards,
    modelKey: 'referee.kCards',
    grid: [8, 12, 17, 23, 30, 40, 55, 75, 100],
    target: ['cards', 'teamCards'],
    segment: 'arbitro-conocido',
    affects: STATS,
    benchHook: 'stats.adjust con refereeMultipliers(…, { kCards })',
    slot: 0,
  },
  {
    id: 'dc.xi',
    label: 'Dixon-Coles: decaimiento temporal ξ',
    description: 'Peso de los partidos antiguos en el modelo de goles por liga: w = exp(−ξ·días).',
    codeDefault: MODEL.dcXi,
    modelKey: 'dcXi',
    grid: [0.0008, 0.0011, 0.0015, 0.0019, 0.0024, 0.003, 0.0038],
    target: ['rps', 'ouBrier'],
    affects: { ratings: true, dc: true, stats: false, players: true },
    benchHook: 'dc.xi',
    slot: 1,
    show: (v) => `${v} (vida media ≈ ${Math.round(Math.log(2) / v)} días)`,
  },
  {
    id: 'stats.halfLifeDays',
    label: 'Estadísticas: vida media de los partidos',
    description: 'Días en que el peso de un partido en las tasas de córners, tarjetas, faltas y tiros se reduce a la mitad.',
    codeDefault: HALF_LIFE_DAYS,
    grid: [60, 80, 100, 125, 150, 180, 220, 270, 330],
    target: STAT_TARGET,
    affects: STATS,
    benchHook: 'stats.halfLifeDays (no llega a los factores del rival de las props)',
    slot: 1,
  },
  {
    id: 'referee.kFouls',
    label: 'Árbitro: contracción en faltas',
    description: 'Partidos ficticios con que la severidad del árbitro en faltas se contrae hacia 1 (solo con árbitro conocido).',
    codeDefault: MODEL.referee.kFouls,
    modelKey: 'referee.kFouls',
    grid: [8, 12, 17, 23, 30, 40, 55, 75, 100],
    target: ['fouls'],
    segment: 'arbitro-conocido',
    affects: STATS,
    benchHook: 'stats.adjust con refereeMultipliers(…, { kFouls })',
    slot: 1,
  },
  {
    id: 'elo.homeAdv',
    label: 'Elo: ventaja de campo',
    description: 'Puntos Elo que se suman al local (en los ratings y en la conversión a probabilidades).',
    codeDefault: MODEL.eloHomeAdv,
    modelKey: 'eloHomeAdv',
    grid: [45, 50, 55, 60, 65, 70, 75, 80, 85],
    target: ['rps'],
    affects: { ratings: true, dc: false, stats: false, players: true },
    benchHook: 'elo.homeAdv',
    slot: 2,
  },
  {
    id: 'totals.s',
    label: 'Goles sin línea de la casa: contracción del total',
    description: 'Partidos sin línea de goles de la casa (no copas): el total esperado se contrae hacia la media de la competición, T′ = L + s·(T − L).',
    codeDefault: MODEL.totalShrink.s,
    modelKey: 'totalShrink.s',
    grid: [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1],
    target: ['ouBrier', 'teamGoals'],
    segment: 'sin-linea-goles',
    affects: { ratings: false, dc: false, stats: false, players: true },
    benchHook: 'totals.adjustTotal con shrinkFactor(…, s)',
    slot: 2,
  },
  {
    id: 'props.oppForN',
    label: 'Props: contracción del nivel propio del equipo',
    description: 'Partidos ficticios del «a favor» del propio equipo en los factores del rival de las props de tiros y tarjetas.',
    codeDefault: MODEL.propsOppShrink.forN,
    modelKey: 'propsOppShrink.forN',
    grid: [1, 2, 4, 6, 9, 13, 20, 30, 40],
    target: ['pSot1', 'pShots2', 'pCard'],
    affects: PROPS,
    benchHook: 'players.adjust con oppFactorAdjust(…, { forN })',
    slot: 2,
  },
  {
    id: 'players.rateHalfLifeDays',
    label: 'Props: vida media de las tasas por 90',
    description: 'Días en que el peso de un partido en las tasas por 90 de cada jugador se reduce a la mitad (0 = todas las líneas del año pesan igual).',
    codeDefault: 0,
    grid: [60, 90, 120, 180, 270, 365, 0],
    target: PROP_TARGET,
    affects: PROPS,
    benchHook: 'players.rateHalfLifeDays',
    slot: 3,
    show: (v) => (v === 0 ? 'sin ponderar' : `${v} días`),
  },
  {
    id: 'stats.leaguePriorN',
    label: 'Estadísticas: contracción de la media de la competición',
    description: 'Partidos ficticios con que la media de córners, tarjetas, faltas y tiros de cada competición se contrae hacia los valores por defecto.',
    codeDefault: LEAGUE_PRIOR_N,
    grid: [5, 10, 15, 20, 30, 45, 70],
    target: STAT_TARGET,
    affects: STATS,
    benchHook: 'stats.leaguePriorN',
    slot: 3,
  },
  {
    id: 'props.oppAgN',
    label: 'Props: contracción de lo que concede el rival',
    description: 'Partidos ficticios del «en contra» del rival en los factores del rival de las props de tiros y tarjetas.',
    codeDefault: MODEL.propsOppShrink.agN,
    modelKey: 'propsOppShrink.agN',
    grid: [10, 15, 20, 30, 40, 55, 75, 100],
    target: ['pSot1', 'pShots2', 'pCard'],
    affects: PROPS,
    benchHook: 'players.adjust con oppFactorAdjust(…, { agN })',
    slot: 3,
  },
];

export const PARAM_BY_ID: ReadonlyMap<string, TunableParam> = new Map(TUNABLE_PARAMS.map((p) => [p.id, p]));

const EPS = 1e-9;

/** Posición de `v` en la rejilla de `p` (−1 si no está). */
export function gridIndex(p: TunableParam, v: number): number {
  return p.grid.findIndex((g) => Math.abs(g - v) <= EPS * Math.max(1, Math.abs(g)));
}

/** Vecinos de `v` en la rejilla (uno en los extremos). `v` debe estar en la rejilla. */
export function neighbours(p: TunableParam, v: number): number[] {
  const i = gridIndex(p, v);
  if (i < 0) throw new Error(`${p.id}: ${v} no está en la rejilla`);
  return [p.grid[i - 1], p.grid[i + 1]].filter((x): x is number => x !== undefined);
}

/** Valor activo (campeón) de un parámetro. */
export function paramValue(id: string): number {
  const p = PARAM_BY_ID.get(id);
  if (!p) throw new Error(`Parámetro desconocido: ${id}`);
  return modelParam(id, p.codeDefault);
}

/** Texto de un valor. */
export function showParam(p: TunableParam, v: number): string {
  return p.show ? p.show(v) : String(v);
}

// ---------------------------------------------------------------------------
// Archivos de estado (data-store/learning)
// ---------------------------------------------------------------------------

export const LEARNING_DIR = path.join(STORE_DIR, 'learning');
export const PARAMS_FILE_NAME = 'params.json';
export const TUNING_LOG_FILE_NAME = 'tuning-log.json';

export interface ParamChange {
  at: string;
  paramId: string;
  from: number;
  to: number;
  roundId: string;
}

/** data-store/learning/params.json: sobrescrituras del campeón frente a los valores del código. */
export interface ParamsFile {
  version: 1;
  updatedAt: string;
  overrides: Record<string, number>;
  history: ParamChange[];
}

/**
 * Valida unas sobrescrituras: ids conocidos y valores finitos de la rejilla. Lo inválido se ignora con un aviso; un
 * valor igual al del código se omite (no cambia nada). Claves ordenadas. `invalid`: los avisos de valores inválidos de
 * parámetros CONOCIDOS (o un `overrides` que no es un objeto); un id que ya no está en el registro solo da aviso.
 */
export function validateOverrides(raw: unknown): { overrides: Record<string, number>; warnings: string[]; invalid: string[] } {
  const warnings: string[] = [];
  const invalid: string[] = [];
  const out: Record<string, number> = {};
  if (raw === undefined || raw === null) return { overrides: out, warnings, invalid };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    const w = 'overrides no es un objeto: se ignora';
    return { overrides: out, warnings: [w], invalid: [w] };
  }
  for (const id of Object.keys(raw).sort()) {
    const v = (raw as Record<string, unknown>)[id];
    const p = PARAM_BY_ID.get(id);
    if (!p) {
      warnings.push(`parámetro desconocido «${id}»: se ignora`);
      continue;
    }
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      const w = `${id}: valor no numérico o no finito (${JSON.stringify(v)}): se ignora`;
      warnings.push(w);
      invalid.push(w);
      continue;
    }
    const i = gridIndex(p, v);
    if (i < 0) {
      const w = `${id}: ${v} fuera de la rejilla [${p.grid.join(', ')}]: se ignora`;
      warnings.push(w);
      invalid.push(w);
      continue;
    }
    const g = p.grid[i];
    if (g === p.codeDefault) continue;
    out[id] = g;
  }
  return { overrides: out, warnings, invalid };
}

/** Entrada del historial con lo que exige el validador a lo publicado (fecha legible, id válido, ronda, valores finitos). */
function isChange(x: unknown): x is ParamChange {
  if (!x || typeof x !== 'object') return false;
  const c = x as Record<string, unknown>;
  return (
    typeof c.at === 'string' &&
    Number.isFinite(Date.parse(c.at)) &&
    typeof c.paramId === 'string' &&
    LEARNING_PARAM_ID_RE.test(c.paramId) &&
    typeof c.roundId === 'string' &&
    c.roundId.trim() !== '' &&
    typeof c.from === 'number' &&
    Number.isFinite(c.from) &&
    typeof c.to === 'number' &&
    Number.isFinite(c.to)
  );
}

/**
 * Lee params.json (null si no existe). Nunca lanza: para el build, un archivo ilegible equivale a no tener
 * sobrescrituras (`warnings`, que el build muestra y sigue). `problems`: por qué el archivo NO es un estado fiel
 * (JSON ilegible, otra versión, `overrides` ausente o que no es un objeto, un valor inválido de un parámetro conocido,
 * `history` que no es una lista o con entradas mal formadas, `updatedAt` que no es texto). Con alguno, el autoajuste
 * (scripts/autotune.ts) se niega a ejecutar una ronda y no escribe nada: nunca empieza de cero sin avisar. Un parámetro
 * que ya no está en el registro solo da aviso (quitarlo del registro es una decisión de diseño).
 */
export function readParamsFile(dir: string = LEARNING_DIR): { file: ParamsFile | null; overrides: Record<string, number>; warnings: string[]; problems: string[] } {
  const f = path.join(dir, PARAMS_FILE_NAME);
  if (!fs.existsSync(f)) return { file: null, overrides: {}, warnings: [], problems: [] };
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (e) {
    const w = `${PARAMS_FILE_NAME} ilegible (${e instanceof Error ? e.message : e}): se usan los valores del código`;
    return { file: null, overrides: {}, warnings: [w], problems: [w] };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || (raw as { version?: unknown }).version !== 1) {
    const w = `${PARAMS_FILE_NAME}: versión desconocida: se usan los valores del código`;
    return { file: null, overrides: {}, warnings: [w], problems: [w] };
  }
  const r = raw as Partial<ParamsFile>;
  const { overrides, warnings, invalid } = validateOverrides(r.overrides);
  const problems = invalid.map((w) => `${PARAMS_FILE_NAME}: ${w}`);
  if (r.overrides === undefined || r.overrides === null) problems.push(`${PARAMS_FILE_NAME}: falta «overrides»`);
  const history = Array.isArray(r.history) ? r.history.filter(isChange) : [];
  if (!Array.isArray(r.history)) problems.push(`${PARAMS_FILE_NAME}: «history» no es una lista`);
  else if (history.length < r.history.length) problems.push(`${PARAMS_FILE_NAME}: ${r.history.length - history.length} de ${r.history.length} entradas del historial mal formadas`);
  if (typeof r.updatedAt !== 'string') problems.push(`${PARAMS_FILE_NAME}: «updatedAt» no es texto`);
  return {
    file: { version: 1, updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : '', overrides, history },
    overrides,
    warnings,
    problems,
  };
}

/**
 * Arranque del build y del banco: lee data-store/learning/params.json, valida y activa las sobrescrituras. Sin archivo
 * (o vacío) no cambia nada. Devuelve las activadas.
 */
export function applyParamsFile(dir: string = LEARNING_DIR, warn: (m: string) => void = (m) => console.warn(`AVISO parámetros: ${m}`)): Record<string, number> {
  const { overrides, warnings } = readParamsFile(dir);
  for (const w of warnings) warn(w);
  setActiveOverrides(overrides);
  return overrides;
}

/** Escritura atómica de un JSON de estado (archivo temporal + rename). */
export function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

export function writeParamsFile(file: ParamsFile, dir: string = LEARNING_DIR): void {
  writeJsonAtomic(path.join(dir, PARAMS_FILE_NAME), file);
}
