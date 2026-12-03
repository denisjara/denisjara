/**
 * Autoajuste semanal campeón/aspirante (regla pre-registrada en pipeline/learning/autotune.ts).
 *
 *   npm run learn:tune -- [--force] [--dry-run] [--now=2026-12-03T12:00:00Z] [--state-dir=dir] [--params=a,b]
 *   (las opciones con valor también como «--state-dir dir»)
 *   npx tsx scripts/autotune.ts [las mismas opciones]
 *
 *   --force      ronda aunque la última tenga menos de 7 días
 *   --dry-run    calcula y muestra la decisión sin escribir data-store/learning/
 *   --now        (diagnóstico) instante de referencia en lugar de ahora; solo con --dry-run (una ronda guardada con
 *                otra fecha desordenaría el calendario de las siguientes)
 *   --state-dir  directorio del estado (por defecto data-store/learning)
 *   --params     (diagnóstico) revisa estos parámetros en lugar de los de la rotación; solo con --dry-run
 *
 * Con npm, las opciones van DESPUÉS de `--`: `npm run learn:tune --dry-run` (sin `--`) se lo queda npm, que no se lo
 * pasa al script (solo deja npm_config_dry_run=true en el entorno). Por eso, si el entorno trae --dry-run, --now,
 * --state-dir o --params tragadas por npm (o puestas en .npmrc o en una variable npm_config_*, que npm también exporta)
 * y esa opción NO llega en los argumentos, el script se niega a hacer nada. Un --force perdido no se comprueba: solo
 * significa «no forzar», que es lo seguro (y `force=true` en .npmrc es habitual para otras cosas).
 *
 * Códigos de salida: 0 si no toca ronda, si la ronda no adopta nada y si adopta algo (el resumen de una línea lo dice);
 * 1 si hay un error, también si params.json o tuning-log.json existen pero no se pueden leer o validar, o si falta
 * params.json y tuning-log.json registra rondas (nunca se empieza de cero sin avisar: no se escribe nada); 2 si la llamada es incorrecta (argumento desconocido o sin `--`, opción
 * tragada por npm, --now o --params sin --dry-run, --now inválido, parámetro desconocido). Escribe params.json
 * (campeón e historial de cambios) y tuning-log.json (todas las rondas).
 */
import path from 'node:path';
import { COMPETITIONS } from '../pipeline/config';
import { loadAllStores } from '../pipeline/store';
import { dataNow, storeFingerprint, type EvalData } from '../pipeline/experiments/bench';
import { isDue, lastRound, nextState, readState, rotationFor, runRound, writeState } from '../pipeline/learning/autotune';
import { LEARNING_DIR, PARAM_BY_ID, showParam, type TunableParam } from '../pipeline/learning/params';

/** Opciones del script (sin el `--`). */
export const KNOWN_OPTIONS = ['force', 'dry-run', 'now', 'state-dir', 'params'] as const;
/** Opciones con valor: `--nombre=valor` o `--nombre valor`. */
const VALUED = new Set<string>(['now', 'state-dir', 'params']);

/** Margen para una última ronda «en el futuro» (relojes algo desfasados). */
const FUTURE_SLACK_MS = 5 * 60_000;

/**
 * Lee los argumentos: solo «--nombre», «--nombre=valor» o (opciones con valor) «--nombre valor» de una opción conocida;
 * cualquier otra cosa (una palabra suelta como «dry-run» o «force», «-n», «--banana») es desconocida. Si una opción se
 * repite, vale la primera.
 */
export function parseArgs(args: readonly string[]): { opts: Map<string, string>; unknown: string[] } {
  const known = new Set<string>(KNOWN_OPTIONS);
  const opts = new Map<string, string>();
  const unknown: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const name = a.startsWith('--') ? a.slice(2).split('=')[0] : '';
    if (!known.has(name)) {
      unknown.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    let value = eq >= 0 ? a.slice(eq + 1) : '';
    if (eq < 0 && VALUED.has(name) && i + 1 < args.length && !args[i + 1].startsWith('--')) value = args[++i];
    if (!opts.has(name)) opts.set(name, value);
  }
  return { opts, unknown };
}

/** Opciones que, si se pierden, cambian lo que hace el script (un --force perdido solo es «no forzar»: seguro). */
const SWALLOW_CHECKED = ['dry-run', 'now', 'state-dir', 'params'] as const;

/**
 * Opciones del script que npm se ha quedado: `npm run learn:tune --dry-run` (sin `--`) no pasa --dry-run al script y
 * solo deja npm_config_dry_run en el entorno (igual con --now, --state-dir y --params). npm también exporta así lo que
 * viene de .npmrc o de variables npm_config_*, así que solo cuenta si la misma opción NO llega en `args`. --force no se
 * comprueba (perderlo es seguro).
 */
export function swallowedByNpm(env: NodeJS.ProcessEnv, args: readonly string[] = []): string[] {
  const given = parseArgs(args).opts;
  return SWALLOW_CHECKED.filter((o) => {
    const v = env[`npm_config_${o.replace(/-/g, '_')}`];
    if (v === undefined || v === '' || given.has(o)) return false;
    // un booleano desactivado (dry-run=false en .npmrc) no es una opción perdida
    return !(o === 'dry-run' && v === 'false');
  }).map((o) => `--${o}`);
}

export async function main(args: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const usage = (msg: string) => {
    console.error(msg);
    console.error('Uso: npm run learn:tune -- [--force] [--dry-run] [--now=ISO] [--state-dir=dir] [--params=a,b]');
    return 2;
  };
  const swallowed = swallowedByNpm(env, args);
  if (swallowed.length) {
    return usage(
      `npm tiene ${swallowed.join(' ')} en su configuración pero el script no lo recibe: no se hace nada. Lo normal es que faltara el separador «--» (escribe las opciones después de «--», p. ej. «npm run learn:tune -- --dry-run»); si no, viene de un .npmrc o de una variable npm_config_* del entorno: quítalo de ahí o pasa la misma opción también al script.`,
    );
  }
  const { opts, unknown } = parseArgs(args);
  if (unknown.length) return usage(`Argumentos desconocidos: ${unknown.join(' ')} (las opciones empiezan por «--»)`);
  // las opciones con valor no pueden ir vacías (un «--state-dir» sin valor escribiría en el estado real)
  const empty = [...VALUED].filter((o) => opts.get(o) === '');
  if (empty.length) return usage(`Falta el valor de ${empty.map((o) => `--${o}`).join(', ')} (se escribe --${empty[0]}=valor)`);
  const force = opts.has('force');
  const dryRun = opts.has('dry-run');
  const nowArg = opts.get('now');
  if (nowArg !== undefined && !dryRun) {
    return usage('--now solo es para diagnóstico: úsalo con --dry-run (una ronda guardada con otra fecha desordenaría el calendario de las siguientes).');
  }
  const now = nowArg ? new Date(nowArg) : new Date();
  if (Number.isNaN(now.getTime())) return usage(`--now inválido: ${nowArg}`);
  const dir = path.resolve(opts.get('state-dir') || LEARNING_DIR);
  const only = opts
    .get('params')
    ?.split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (only && !dryRun) return usage('--params solo es para diagnóstico: úsalo con --dry-run (la rotación es parte de la regla pre-registrada).');
  let params: TunableParam[] | undefined;
  if (only) {
    const missing = only.filter((id) => !PARAM_BY_ID.has(id));
    if (missing.length) return usage(`Parámetro desconocido: ${missing.join(', ')}`);
    params = only.map((id) => PARAM_BY_ID.get(id)!);
  }

  const state = readState(dir);
  if (state.problems.length) {
    for (const p of state.problems) console.error(`ERROR estado del autoajuste (${dir}): ${p}`);
    console.error(
      'No se ejecuta ninguna ronda ni se escribe nada: con un estado ilegible o incompleto el autoajuste empezaría de cero y borraría el campeón, su historial o las rondas anteriores. Revisa el archivo (o recupéralo de la caché o de una copia) y vuelve a ejecutar.',
    );
    return 1;
  }
  for (const w of state.warnings) console.warn(`AVISO parámetros: ${w}`);
  const last = lastRound(state.log);
  if (!dryRun && last && Date.parse(last.at) > now.getTime() + FUTURE_SLACK_MS) {
    console.error(`ERROR estado del autoajuste (${dir}): la última ronda (${last.id}, ${last.at}) es posterior a ahora (${now.toISOString()}); no se escribe nada.`);
    return 1;
  }
  const due = isDue(state.log, now, force);
  if (!due.due) {
    console.log(`Autoajuste: no toca ronda (${due.reason}).`);
    return 0;
  }
  const rot = rotationFor(now);
  const list = params ?? rot.params;
  console.log(
    `Autoajuste ${now.toISOString().slice(0, 16)}Z (${due.reason}) · rotación ${rot.slot} · parámetros: ${list.map((p) => `${p.id}=${showParam(p, state.overrides[p.id] ?? p.codeDefault)}`).join(', ')}${dryRun ? ' · SIN ESCRIBIR (--dry-run)' : ''}`,
  );
  const stores = loadAllStores();
  if (!stores.length) {
    console.error('No hay datos en data-store/: ejecuta antes `npm run data:fetch`.');
    return 1;
  }
  const data: EvalData = { stores, configs: COMPETITIONS, now: dataNow(stores), fingerprint: storeFingerprint() };
  const { round, newOverrides } = runRound({ now, data, champion: state.overrides, log: state.log, params, progress: (m) => console.log(`  ${m}`) });
  console.log(
    `  ventanas: selección ${round.windows.select.from.slice(0, 10)} → ${round.windows.select.to.slice(0, 10)} (${round.windows.select.n} partidos) · fresca ${round.windows.fresh.from.slice(0, 16)}Z → ${round.windows.fresh.to.slice(0, 16)}Z (${round.windows.fresh.n})`,
  );
  if (!dryRun) writeState(nextState(state.params, state.log, round, newOverrides), dir);
  const counts = { adoptado: 0, rechazado: 0, 'sin datos': 0 };
  for (const t of round.tested) counts[t.decision]++;
  console.log(
    `Autoajuste ${round.id}: ${round.tested.length} aspirantes de ${round.params.join(', ')} · adoptados: ${round.adopted.length ? round.adopted.join('; ') : 'ninguno'} · rechazados ${counts.rechazado} · sin datos ${counts['sin datos']} · ${round.seconds} s${dryRun ? ' · no escrito (--dry-run)' : ''}`,
  );
  return 0;
}

const isMain = (() => {
  try {
    return !!process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
  } catch {
    return false;
  }
})();

if (isMain) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (e: unknown) => {
      console.error(e instanceof Error ? (e.stack ?? e.message) : e);
      process.exitCode = 1;
    },
  );
}
