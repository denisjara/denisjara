/**
 * Autoajuste semanal campeón/aspirante (regla pre-registrada en pipeline/learning/autotune.ts).
 *
 *   npx tsx scripts/autotune.ts [--force] [--dry-run] [--now=2026-12-03T12:00:00Z] [--state-dir=dir] [--params=a,b]
 *
 *   --force      ronda aunque la última tenga menos de 7 días
 *   --dry-run    calcula y muestra la decisión sin escribir data-store/learning/
 *   --now        instante de referencia (por defecto, ahora)
 *   --state-dir  directorio del estado (por defecto data-store/learning)
 *   --params     (diagnóstico) revisa estos parámetros en lugar de los de la rotación; solo con --dry-run
 *
 * Sale con 0 si no toca ronda, si la ronda no adopta nada y si adopta algo (el resumen de una línea lo dice); con 1
 * si hay un error. Escribe params.json (campeón e historial de cambios) y tuning-log.json (todas las rondas).
 */
import path from 'node:path';
import { COMPETITIONS } from '../pipeline/config';
import { loadAllStores } from '../pipeline/store';
import { dataNow, storeFingerprint, type EvalData } from '../pipeline/experiments/bench';
import { isDue, nextState, readState, rotationFor, runRound, writeState } from '../pipeline/learning/autotune';
import { LEARNING_DIR, PARAM_BY_ID, showParam } from '../pipeline/learning/params';

function argValue(args: string[], name: string): string | undefined {
  const a = args.find((x) => x === `--${name}` || x.startsWith(`--${name}=`));
  if (!a) return undefined;
  const i = a.indexOf('=');
  return i >= 0 ? a.slice(i + 1) : '';
}

export async function main(args: string[]): Promise<number> {
  const known = new Set(['force', 'dry-run', 'now', 'state-dir', 'params']);
  const unknown = args.filter((a) => !known.has(a.replace(/^--/, '').split('=')[0]));
  if (unknown.length) {
    console.error(`Argumentos desconocidos: ${unknown.join(' ')}`);
    return 1;
  }
  const force = argValue(args, 'force') !== undefined;
  const dryRun = argValue(args, 'dry-run') !== undefined;
  const nowArg = argValue(args, 'now');
  const now = nowArg ? new Date(nowArg) : new Date();
  if (Number.isNaN(now.getTime())) {
    console.error(`--now inválido: ${nowArg}`);
    return 1;
  }
  const dir = path.resolve(argValue(args, 'state-dir') || LEARNING_DIR);
  const only = argValue(args, 'params')
    ?.split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (only && !dryRun) {
    console.error('--params solo es para diagnóstico: úsalo con --dry-run (la rotación es parte de la regla pre-registrada).');
    return 1;
  }
  const params = only?.map((id) => {
    const p = PARAM_BY_ID.get(id);
    if (!p) throw new Error(`Parámetro desconocido: ${id}`);
    return p;
  });

  const state = readState(dir);
  for (const w of state.warnings) console.warn(`AVISO parámetros: ${w}`);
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
