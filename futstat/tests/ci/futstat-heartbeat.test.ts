/**
 * Latido horario (.github/workflows/futstat-heartbeat.yml): la cadencia de la actualización no depende de los cron
 * de GitHub (en este repositorio llegan ~2 ejecuciones programadas al día). Los bloques `run:` se ejecutan con bash,
 * un reloj falso (`date` y `sleep` no esperan: avanzan el reloj) y una API de GitHub simulada (`curl` falso):
 *  - web reciente → duerme hasta que toca (como mucho 10 min seguidos) y lanza futstat-daily.yml con origen=latido;
 *  - web antigua → lanza enseguida; ejecución en curso → espera; ejecución creada hace < 30 min → espera;
 *  - API sin respuesta → no lanza nada a ciegas; meta.json ilegible → cuenta desde la última ejecución (como mucho
 *    una por hora) y lo avisa; ejecución activa desde hace más de 180 min → error (atascada) y latido en rojo;
 *  - cancelación → sale enseguida sin lanzar nada; siguiente latido → se lanza a sí mismo, nunca en ráfaga, comprueba
 *    que aparece en Actions y reintenta ~12 min (si no, rojo).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  CURL_STUB,
  DATE_STUB,
  SLEEP_STUB,
  jobBlock,
  jobPermissions,
  loadWorkflow,
  makeTmpRoot,
  readCalls,
  runBlock,
  runOf,
  runScript,
  staticEnv,
  stepField,
  stepLines,
  writeExe,
  type Route,
} from './workflow-helpers';

const wf = loadWorkflow('futstat-heartbeat.yml');
const tmp = makeTmpRoot('futstat-hb-');
afterAll(() => tmp.cleanup());

const watchStep = stepLines(wf, 'beat', { id: 'watch' });
const chainStep = stepLines(wf, 'beat', { id: 'chain' });
const T0 = Date.UTC(2026, 11, 3, 18, 0, 0) / 1000;
const at = (secondsFromT0: number) => new Date((T0 + secondsFromT0) * 1000).toISOString();
const ago = (minutes: number) => at(-minutes * 60);

const META = String.raw`^https://dueno\.github\.io/repo/data/meta\.json\?latido=\d+$`;
const RUNS = String.raw`/repos/dueno/repo/actions/workflows/futstat-daily\.yml/runs\?per_page=20$`;
const CONFIRM = String.raw`/repos/dueno/repo/actions/workflows/futstat-daily\.yml/runs\?event=workflow_dispatch&per_page=5$`;
const DISPATCH = String.raw`/repos/dueno/repo/actions/workflows/futstat-daily\.yml/dispatches$`;
const CHAIN = String.raw`/repos/dueno/repo/actions/workflows/futstat-heartbeat\.yml/dispatches$`;

const meta = (minutesOld: number) => ({ generatedAt: ago(minutesOld) });
const runs = (...list: { status?: string; conclusion?: string | null; createdMinutesAgo: number }[]) => ({
  total_count: list.length,
  workflow_runs: list.map((r, i) => ({
    id: 1000 - i,
    status: r.status ?? 'completed',
    conclusion: r.status && r.status !== 'completed' ? null : (r.conclusion ?? 'success'),
    created_at: ago(r.createdMinutesAgo),
  })),
});
/** Tras lanzar la actualización, la API ya la muestra (creada a la hora del reloj falso). */
const confirmRoute: Route = { match: CONFIRM, after: DISPATCH, body: '{"workflow_runs":[{"id":2000,"status":"queued","created_at":"@@NOW@@"}]}' };
const dispatchOk: Route = { match: DISPATCH, method: 'POST', body: '' };

function prepare(name: string) {
  const dir = tmp.next(name);
  fs.writeFileSync(path.join(dir, 'clock'), String(T0));
  return dir;
}

const fakeBin = { date: DATE_STUB, sleep: SLEEP_STUB };

function runWatch(routes: Route[], env: Record<string, string> = {}) {
  const dir = prepare('watch');
  const r = runScript(dir, runOf(watchStep), {
    routes,
    bin: fakeBin,
    env: {
      ...staticEnv(watchStep),
      GH_TOKEN: 'x',
      PAGES_OWNER: 'dueno',
      PAGES_REPO: 'repo',
      FAKE_CLOCK: path.join(dir, 'clock'),
      SLEEP_LOG: path.join(dir, 'sleeps'),
      ...env,
    },
  });
  const sleeps = fs.existsSync(path.join(dir, 'sleeps')) ? fs.readFileSync(path.join(dir, 'sleeps'), 'utf8').trim().split('\n').map(Number) : [];
  const dispatches = r.calls.filter((c) => c.method === 'POST');
  const clock = Number(fs.readFileSync(path.join(dir, 'clock'), 'utf8'));
  return { ...r, sleeps, dispatches, elapsed: clock - T0 };
}

/** Segundos de reloj falso desde el inicio hasta la comprobación que decidió lanzar (según su hora en el registro). */
function secondsUntilDispatch(r: ReturnType<typeof runWatch>): number {
  const lines = r.stdout.split('\n');
  const idx = lines.findIndex((l) => l.includes('→ lanzar'));
  expect(idx, r.stdout).toBeGreaterThanOrEqual(0);
  const hhmmss = /^(\d\d):(\d\d):(\d\d)Z/.exec(lines[idx])!;
  return (Number(hhmmss[1]) - 18) * 3600 + Number(hhmmss[2]) * 60 + Number(hhmmss[3]);
}

describe('latido: vigilancia (paso watch)', () => {
  it('web reciente: duerme hasta que cumple 60 min (como mucho 10 min seguidos) y lanza la actualización con origen=latido', () => {
    const r = runWatch([{ match: META, body: meta(10) }, { match: RUNS, body: runs({ createdMinutesAgo: 70 }) }, dispatchOk, confirmRoute]);
    expect(r.status, r.stderr).toBe(0);
    expect(secondsUntilDispatch(r)).toBe(50 * 60);
    expect(r.sleeps.slice(0, 5)).toEqual([600, 600, 600, 600, 600]);
    expect(r.dispatches).toHaveLength(1);
    expect(r.dispatches[0].url).toBe('https://api.github.com/repos/dueno/repo/actions/workflows/futstat-daily.yml/dispatches');
    expect(JSON.parse(r.dispatches[0].data!)).toEqual({ ref: 'main', inputs: { origen: 'latido' } });
    expect(r.stdout).toContain('Actualización lanzada (origen=latido) y visible en Actions.');
    expect(r.summary).toMatch(/^Latido: lanzada tras 6 comprobaciones/);
    // El parámetro único de meta.json cambia en cada consulta (caché de Pages).
    const metaUrls = r.calls.filter((c) => c.url.includes('meta.json')).map((c) => c.url);
    expect(new Set(metaUrls).size).toBe(metaUrls.length);
  });

  it('web de 60 min o más y última ejecución antigua: lanza enseguida y deja de vigilar', () => {
    const r = runWatch([{ match: META, body: meta(75) }, { match: RUNS, body: runs({ createdMinutesAgo: 70 }) }, dispatchOk, confirmRoute]);
    expect(r.status, r.stderr).toBe(0);
    expect(secondsUntilDispatch(r)).toBe(0);
    expect(r.dispatches).toHaveLength(1);
    // Solo la espera de confirmación (15 s): no vigila más tras lanzar.
    expect(r.sleeps).toEqual([15]);
    expect(r.calls.filter((c) => c.url.includes('meta.json'))).toHaveLength(1);
  });

  it('ejecución en curso o en cola: espera (consulta cada 3 min) y no lanza otra', () => {
    for (const status of ['in_progress', 'queued', 'waiting', 'pending', 'requested']) {
      // Vigilancia completa (55 min) con la primera; más corta con las demás (mismo camino).
      const full = status === 'in_progress';
      const r = runWatch([{ match: META, body: meta(90) }, { match: RUNS, body: runs({ status, createdMinutesAgo: 80 }) }, dispatchOk], full ? {} : { LOOP_MINUTES: '10' });
      expect(r.status, r.stderr).toBe(0);
      expect(r.dispatches).toEqual([]);
      // Todas las esperas son de 3 min (la última se recorta al final de la vigilancia).
      expect(r.sleeps.length).toBeGreaterThan(full ? 17 : 3);
      expect(r.sleeps.slice(0, -1).every((s) => s === 180)).toBe(true);
      // Vigila como mucho LOOP_MINUTES y termina sin lanzar.
      expect(r.elapsed).toBe((full ? 55 : 10) * 60);
      expect(r.summary).toMatch(/^Latido: sin-lanzar/);
      expect(r.stdout).not.toContain('::error');
    }
  });

  it('ejecución activa desde hace más de 180 min (atascada): avisa con un error una vez, no lanza otra y termina en rojo', () => {
    const r = runWatch([{ match: META, body: meta(250) }, { match: RUNS, body: runs({ status: 'in_progress', createdMinutesAgo: 200 }) }, dispatchOk], { LOOP_MINUTES: '20' });
    expect(r.status).toBe(1);
    expect(r.dispatches).toEqual([]);
    expect(r.stdout.match(/::error title=Ejecución atascada::/g)).toHaveLength(1);
    expect(r.stdout).toContain('ejecución-in_progress-1000-activa-hace-200-min');
    expect(r.sleeps.slice(0, -1).every((x) => x === 180)).toBe(true);
    expect(r.summary).toMatch(/^Latido: sin-lanzar/);
    expect(r.summary).toContain('Ejecución atascada');
    // Una en cola detrás de la atascada no la oculta (se miran todas las activas, no solo la primera).
    const queued = runWatch(
      [{ match: META, body: meta(250) }, { match: RUNS, body: runs({ status: 'pending', createdMinutesAgo: 20 }, { status: 'in_progress', createdMinutesAgo: 300 }) }, dispatchOk],
      { LOOP_MINUTES: '5' },
    );
    expect(queued.status).toBe(1);
    expect(queued.stdout).toContain('ejecución-in_progress-999-activa-hace-300-min');
    // Larga pero legítima (< 180 min durante todo el latido): sin error.
    const long = runWatch([{ match: META, body: meta(150) }, { match: RUNS, body: runs({ status: 'in_progress', createdMinutesAgo: 100 }) }, dispatchOk], { LOOP_MINUTES: '20' });
    expect(long.status).toBe(0);
    expect(long.stdout).not.toContain('::error');
  });

  it('cuando la ejecución en curso termina, espera a que la web nueva cumpla 60 min (no lanza otra enseguida)', () => {
    // La ejecución en curso publica a los 4 min del inicio; la web nueva cumple 60 min a los 64 min (vigilancia
    // alargada a 65 min para verlo en un solo latido; con 55, lo lanza el latido siguiente a la misma hora).
    const r = runWatch(
      [
        { match: META, seq: [meta(70), meta(70), { generatedAt: at(4 * 60) }] },
        { match: RUNS, seq: [runs({ status: 'in_progress', createdMinutesAgo: 3 }), runs({ status: 'in_progress', createdMinutesAgo: 3 }), runs({ createdMinutesAgo: 3 })] },
        dispatchOk,
        confirmRoute,
      ],
      { LOOP_MINUTES: '65' },
    );
    expect(r.status, r.stderr).toBe(0);
    expect(r.sleeps.slice(0, 8)).toEqual([180, 180, 600, 600, 600, 600, 600, 480]);
    expect(secondsUntilDispatch(r)).toBe(64 * 60);
    expect(r.dispatches).toHaveLength(1);
  });

  it('separación mínima: si la última ejecución (p. ej. un fallo) se creó hace < 30 min, espera a que se cumplan', () => {
    const r = runWatch([
      { match: META, body: meta(80) },
      { match: RUNS, body: runs({ conclusion: 'failure', createdMinutesAgo: 10 }, { createdMinutesAgo: 140 }) },
      dispatchOk,
      confirmRoute,
    ]);
    expect(r.status, r.stderr).toBe(0);
    expect(secondsUntilDispatch(r)).toBe(20 * 60);
    expect(r.sleeps.slice(0, 2)).toEqual([600, 600]);
    expect(r.dispatches).toHaveLength(1);
  });

  it('API de ejecuciones sin respuesta o con basura: no lanza nada a ciegas y sigue vigilando', () => {
    for (const body of [null, '<html>', '{"workflow_runs":{}}']) {
      const full = body === null;
      const r = runWatch([{ match: META, body: meta(200) }, { match: RUNS, body }, dispatchOk], full ? {} : { LOOP_MINUTES: '10' });
      expect(r.status, r.stderr).toBe(0);
      expect(r.dispatches).toEqual([]);
      expect(r.stdout).toContain('api-sin-respuesta → esperar');
      expect(r.elapsed).toBe((full ? 55 : 10) * 60);
    }
  });

  it('meta.json ilegible, sin generatedAt, 404 o muy en el futuro: cuenta 60 min desde la última ejecución y lo avisa', () => {
    for (const body of [null, 'no es json', '{}', { generatedAt: ago(-120) }]) {
      const r = runWatch([{ match: META, body }, { match: RUNS, body: runs({ createdMinutesAgo: 45 }) }, dispatchOk, confirmRoute]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain('web-ilegible,usa-última-ejecución-hace-45-min → esperar');
      // No cada 30 min (separación mínima), sino a los 60 min de la última ejecución.
      expect(secondsUntilDispatch(r)).toBe(15 * 60);
      expect(r.stdout).toContain('web-ilegible,toca-actualizar → lanzar');
      expect(r.dispatches).toHaveLength(1);
      // Aviso visible, una sola vez por latido.
      expect(r.stdout.match(/::warning title=Latido::No se puede leer data\/meta\.json/g)).toHaveLength(1);
    }
    const stale = runWatch([{ match: META, body: null }, { match: RUNS, body: runs({ createdMinutesAgo: 70 }) }, dispatchOk, confirmRoute]);
    expect(secondsUntilDispatch(stale)).toBe(0);
    // Sin ejecuciones anteriores: lanza.
    expect(secondsUntilDispatch(runWatch([{ match: META, body: null }, { match: RUNS, body: runs() }, dispatchOk, confirmRoute]))).toBe(0);
    // Ligeramente en el futuro (< 1 h): reciente.
    const r = runWatch([{ match: META, body: { generatedAt: ago(-20) } }, { match: RUNS, body: runs({ createdMinutesAgo: 45 }) }, dispatchOk]);
    expect(r.dispatches).toEqual([]);
    expect(r.stdout).not.toContain('::warning');
  });

  it('si el lanzamiento falla, lo reintenta 3 veces, avisa y vuelve a probar a los 10 min', () => {
    const r = runWatch([{ match: META, body: meta(90) }, { match: RUNS, body: runs({ createdMinutesAgo: 90 }) }, { match: DISPATCH, method: 'POST', body: null }]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('::warning title=Latido::No se pudo lanzar futstat-daily.yml; se reintenta en 10 min.');
    expect(r.sleeps.slice(0, 4)).toEqual([10, 20, 30, 600]);
    expect(r.dispatches.length % 3).toBe(0);
    expect(r.dispatches.length).toBeGreaterThanOrEqual(6);
    expect(r.summary).toMatch(/^Latido: sin-lanzar/);
  });

  it('si la ejecución lanzada no aparece todavía en la lista, avisa pero no lanza otra', () => {
    const r = runWatch([{ match: META, body: meta(90) }, { match: RUNS, body: runs({ createdMinutesAgo: 90 }) }, dispatchOk]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.dispatches).toHaveLength(1);
    expect(r.stdout).toContain('::warning title=Latido::Actualización lanzada, pero todavía no aparece');
    expect(r.sleeps).toEqual([15, 15, 15, 15, 15, 15]);
  });

  it('cancelado (lo sustituye un latido nuevo) mientras duerme: sale enseguida sin lanzar nada', async () => {
    const dir = prepare('cancel');
    const bin = path.join(dir, 'bin');
    writeExe(path.join(bin, 'curl'), CURL_STUB);
    writeExe(path.join(bin, 'date'), DATE_STUB);
    // `sleep` que de verdad espera (para poder cancelar durante la espera).
    writeExe(path.join(bin, 'sleep'), `#!/usr/bin/env bash\necho "$1" >> "$SLEEP_LOG"\nexec /bin/sleep 20\n`);
    fs.writeFileSync(path.join(dir, 'routes.json'), JSON.stringify([{ match: META, body: meta(10) }, { match: RUNS, body: runs({ createdMinutesAgo: 70 }) }, dispatchOk]));
    fs.writeFileSync(path.join(dir, 'watch.sh'), runOf(watchStep));
    const env = {
      ...staticEnv(watchStep),
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      GH_TOKEN: 'x',
      PAGES_OWNER: 'dueno',
      PAGES_REPO: 'repo',
      GITHUB_API_URL: 'https://api.github.com',
      GITHUB_REPOSITORY: 'dueno/repo',
      RUNNER_TEMP: dir,
      GITHUB_STEP_SUMMARY: path.join(dir, 'summary'),
      STUB_LOG: path.join(dir, 'curl.log'),
      STUB_ROUTES: path.join(dir, 'routes.json'),
      FAKE_CLOCK: path.join(dir, 'clock'),
      SLEEP_LOG: path.join(dir, 'sleeps'),
    };
    const child = spawn('bash', ['-e', path.join(dir, 'watch.sh')], { env, cwd: dir });
    let stdout = '';
    child.stdout.on('data', (d) => (stdout += d));
    const started = Date.now();
    while (!fs.existsSync(path.join(dir, 'sleeps')) && Date.now() - started < 15_000) await new Promise((res) => setTimeout(res, 50));
    expect(fs.existsSync(path.join(dir, 'sleeps'))).toBe(true);
    const t = Date.now();
    child.kill('SIGTERM');
    const code = await new Promise<number | null>((res) => child.on('close', (c) => res(c)));
    expect(Date.now() - t).toBeLessThan(5_000);
    expect(code).toBe(143);
    expect(stdout).toContain('Latido cancelado: no se lanza nada más.');
    expect(readCalls(path.join(dir, 'curl.log')).filter((c) => c.method === 'POST')).toEqual([]);
  });
});

describe('latido: siguiente latido (paso chain)', () => {
  const SELF = 77;
  const HB_RUNS = String.raw`/repos/dueno/repo/actions/workflows/futstat-heartbeat\.yml/runs\?per_page=10$`;
  const runChain = (beatStartAgoSeconds: number | null, routes: Route[]) => {
    const dir = prepare('chain');
    const env: Record<string, string> = {
      ...staticEnv(chainStep),
      GH_TOKEN: 'x',
      GITHUB_RUN_ID: String(SELF),
      FAKE_CLOCK: path.join(dir, 'clock'),
      SLEEP_LOG: path.join(dir, 'sleeps'),
    };
    if (beatStartAgoSeconds !== null) env.BEAT_START = String(T0 - beatStartAgoSeconds);
    const r = runScript(dir, runOf(chainStep), { routes, bin: fakeBin, env });
    const sleeps = fs.existsSync(path.join(dir, 'sleeps')) ? fs.readFileSync(path.join(dir, 'sleeps'), 'utf8').trim().split('\n').map(Number) : [];
    const posts = r.calls.filter((c) => c.method === 'POST');
    return { ...r, sleeps, posts };
  };
  const chainOk: Route = { match: CHAIN, method: 'POST', body: '' };
  /** Solo el latido actual (creado hace 40 min): el siguiente todavía no aparece. */
  const onlySelf: Route = { match: HB_RUNS, body: { workflow_runs: [{ id: SELF, status: 'in_progress', created_at: ago(40) }] } };
  /** Tras lanzarlo, la API muestra el latido nuevo (creado a la hora del reloj falso). */
  const visible: Route = { match: HB_RUNS, after: CHAIN, body: `{"workflow_runs":[{"id":${SELF + 1},"status":"queued","created_at":"@@NOW@@"},{"id":${SELF},"status":"in_progress","created_at":"${ago(40)}"}]}` };

  it('se lanza a sí mismo en main y comprueba que el latido nuevo aparece en Actions', () => {
    const r = runChain(30 * 60, [chainOk, visible, onlySelf]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.sleeps).toEqual([15]);
    expect(r.posts).toHaveLength(1);
    expect(r.posts[0].url).toBe('https://api.github.com/repos/dueno/repo/actions/workflows/futstat-heartbeat.yml/dispatches');
    expect(JSON.parse(r.posts[0].data!)).toEqual({ ref: 'main' });
    expect(r.summary).toContain('Siguiente latido lanzado y visible en Actions.');
  });

  it('un latido dura al menos 10 min: si terminó antes (p. ej. un error inmediato), espera antes de lanzar el siguiente', () => {
    expect(runChain(2 * 60, [chainOk, visible]).sleeps).toEqual([480, 15]);
    expect(runChain(null, [chainOk, visible]).sleeps).toEqual([600, 15]);
  });

  it('API caída unos minutos: reintenta con espera creciente (15 s, 30 s, 1 min, 2 min…) y lo consigue', () => {
    const r = runChain(30 * 60, [{ match: CHAIN, method: 'POST', seq: [null, null, null, null, ''] }, visible]);
    expect(r.status, r.stdout).toBe(0);
    expect(r.posts).toHaveLength(5);
    expect(r.sleeps).toEqual([15, 30, 60, 120, 15]);
    expect(r.stdout.match(/::warning title=Latido::No se pudo lanzar el siguiente latido/g)).toHaveLength(4);
  });

  it('si no puede lanzarlo en 12 min, falla en rojo sin una espera inútil al final', () => {
    const r = runChain(30 * 60, [{ match: CHAIN, method: 'POST', body: null }]);
    expect(r.status).toBe(1);
    expect(r.sleeps).toEqual([15, 30, 60, 120, 120, 120, 120, 120]);
    expect(r.sleeps.reduce((a, b) => a + b, 0)).toBeLessThan(12 * 60);
    expect(r.posts).toHaveLength(9);
    expect(r.stdout).toContain('::error title=Latido interrumpido::');
  });

  it('lanzado (2xx) pero no aparece en Actions: lo vuelve a lanzar y, si nunca aparece, falla en rojo', () => {
    // La lista solo trae el propio latido, aunque sea reciente: no cuenta como el siguiente.
    const selfRecent: Route = { match: HB_RUNS, body: `{"workflow_runs":[{"id":${SELF},"status":"in_progress","created_at":"@@NOW@@"}]}` };
    for (const runsRoute of [onlySelf, selfRecent, { match: HB_RUNS, body: null }]) {
      const r = runChain(30 * 60, [chainOk, runsRoute]);
      expect(r.status).toBe(1);
      expect(r.posts.length).toBeGreaterThanOrEqual(2);
      expect(r.stdout).toContain('::warning title=Latido::El siguiente latido no aparece en Actions tras lanzarlo');
      expect(r.stdout).toContain('::error title=Latido interrumpido::');
      expect(r.summary).not.toContain('visible en Actions');
    }
    // Aparece tras el segundo lanzamiento: verde.
    const second: Route = { match: HB_RUNS, seq: [...Array(10).fill({ workflow_runs: [] }), `{"workflow_runs":[{"id":${SELF + 5},"status":"queued","created_at":"@@NOW@@"}]}`] };
    const r = runChain(30 * 60, [chainOk, second]);
    expect(r.status, r.stdout).toBe(0);
    expect(r.posts).toHaveLength(2);
  });
});

describe('latido: estructura y seguridad', () => {
  const beat = jobBlock(wf, 'beat');

  it('nombre, disparadores y una sola cadena viva', () => {
    expect(wf.text).toMatch(/^name: "FutStat Lab — latido horario"$/m);
    expect(wf.text).toMatch(/\non:\n {2}# .*\n {2}# .*\n {2}workflow_dispatch:\n/);
    expect(wf.text).toMatch(/\n {2}push:\n {4}branches: \[main\]\n {4}paths:\n {6}- '\.github\/workflows\/futstat-heartbeat\.yml'\n/);
    expect([...wf.text.matchAll(/^\s+- cron: '([^']+)'/gm)].map((m) => m[1])).toEqual(['41 */2 * * *']);
    expect(wf.text).toMatch(
      /\nconcurrency:\n {2}group: \$\{\{ github\.ref == 'refs\/heads\/main' && 'futstat-heartbeat' \|\| format\('futstat-heartbeat-otra-rama-\{0\}', github\.run_id\) \}\}\n {2}cancel-in-progress: true\n/,
    );
  });

  it('solo en main, permisos mínimos, sin checkout ni actions, y tiempos acotados', () => {
    expect(beat).toMatch(/\n {4}if: github\.ref == 'refs\/heads\/main'\n/);
    expect(wf.text).toMatch(/^permissions: \{\}$/m);
    expect(jobPermissions(wf, 'beat')).toEqual({ actions: 'write' });
    expect(beat).not.toMatch(/uses:|checkout/);
    expect(/\n {4}timeout-minutes: (\d+)\n/.exec(beat)?.[1]).toBe('75');
    expect(stepField(watchStep, 'timeout-minutes')).toBe('60');
    const env = staticEnv(watchStep);
    expect(env).toMatchObject({ MAIN_WORKFLOW: 'futstat-daily.yml', DISPATCH_REF: 'main', TARGET_MINUTES: '60', MIN_SPACING_MINUTES: '30', LOOP_MINUTES: '55', STUCK_MINUTES: '180' });
    expect(Number(env.LOOP_MINUTES) + 5).toBeLessThanOrEqual(Number(stepField(watchStep, 'timeout-minutes')));
    // Vigilancia + lanzar y confirmar el siguiente latido caben en el job.
    const chain = staticEnv(chainStep);
    expect(Number(env.LOOP_MINUTES) + 3 + Number(chain.CHAIN_BUDGET_MINUTES) + 3).toBeLessThanOrEqual(75);
    expect(Number(stepField(chainStep, 'timeout-minutes'))).toBeGreaterThanOrEqual(Number(chain.MIN_BEAT_MINUTES) + Number(chain.CHAIN_BUDGET_MINUTES) + 3);
  });

  it('el siguiente latido solo se lanza si este no fue cancelado; el primer paso anota la hora de inicio', () => {
    expect(stepField(chainStep, 'if')).toBe('${{ !cancelled() }}');
    expect(staticEnv(chainStep)).toMatchObject({ HEARTBEAT_WORKFLOW: 'futstat-heartbeat.yml', CHAIN_REF: 'main' });
    expect(beat).toMatch(/- name: Inicio del latido\n {8}run: echo "BEAT_START=\$\(date -u \+%s\)" >> "\$GITHUB_ENV"\n/);
  });

  it('lanza el workflow principal con la entrada que la puerta reconoce (origen=latido)', () => {
    const daily = loadWorkflow('futstat-daily.yml');
    expect(daily.text).toMatch(/\n {8}options:\n {10}- manual\n {10}- latido\n/);
    expect(runBlock(daily, 'gate', 'decide')).toContain('[ "$EVENT_NAME" = "workflow_dispatch" ] && [ "$ORIGEN" = "latido" ]');
    expect(runOf(watchStep)).toContain(`printf '{"ref":"%s","inputs":{"origen":"latido"}}' "$DISPATCH_REF"`);
  });
});
