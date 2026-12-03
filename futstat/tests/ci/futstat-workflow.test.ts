/**
 * Workflow de publicación (.github/workflows/futstat-daily.yml), revisión adversarial de CI. Los bloques `run:` se
 * ejecutan de verdad con bash y una API de GitHub simulada (`curl` falso):
 *  - puerta (job gate): antigüedad de meta.json, commit desplegado, origen=latido tratado como programada, y espera
 *    exponencial tras compilaciones fallidas del mismo commit (cuentan build/deploy fallidos; no las ejecuciones que
 *    la puerta dejó sin compilar, las canceladas ni las que solo fallaron en el autoajuste);
 *  - prefiltro del autoajuste: regla de 7 días y, si el job learn falló en las últimas 24 h, no se relanza;
 *  - almacén: si la caché no devuelve nada se restaura la copia de seguridad más reciente que pase check-store
 *    (o se falla sin guardar nada); copia diaria; el almacén tras el build solo pasa a la caché que restaura la
 *    siguiente ejecución después de un despliegue correcto (job promote), y learn lo encuentra en cualquier intento;
 *  - invariantes de seguridad: actions fijadas a SHA, sin `${{ }}` dentro de `run:`, permisos mínimos.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterAll, describe, expect, it } from 'vitest';
import { RULE } from '../../pipeline/learning/autotune';
import {
  jobBlock,
  jobNames,
  jobOutputs,
  jobPermissions,
  loadWorkflow,
  makeTmpRoot,
  runBlock,
  runOf,
  runScript,
  staticEnv,
  stepField,
  stepLines,
  stepWith,
  type Route,
} from './workflow-helpers';

const wf = loadWorkflow('futstat-daily.yml');
const tmp = makeTmpRoot('futstat-wf-');
afterAll(() => tmp.cleanup());

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const jobName = (job: string) => /^ {4}name: (.+)$/m.exec(jobBlock(wf, job))?.[1].trim();

// ---------------------------------------------------------------------------------------------------------------
// Puerta
// ---------------------------------------------------------------------------------------------------------------

const gateStep = stepLines(wf, 'gate', { id: 'decide' });
const BUILD_NAME = jobName('build')!;
const DEPLOY_NAME = jobName('deploy')!;

const META = String.raw`/data/meta\.json\?gate=\d+$`;
const DEPLOYS = String.raw`/repos/dueno/repo/deployments\?environment=github-pages&per_page=1$`;
const RUNS = String.raw`/repos/dueno/repo/actions/workflows/futstat-daily\.yml/runs\?status=completed&per_page=100$`;
const jobsOf = (id: number) => String.raw`/repos/dueno/repo/actions/runs/${id}/jobs\?per_page=50$`;

interface FakeRun {
  id: number;
  ago: number;
  conclusion: string;
  sha?: string;
  branch?: string;
  /** Resultado de los jobs build y deploy (y learn) de la ejecución. */
  jobs?: { build: string | null; deploy: string | null; learn?: string | null };
  /** Duración (min) desde run_started_at hasta updated_at: una que solo pasó la puerta dura segundos. */
  minutes?: number;
}

function runsRoutes(runs: FakeRun[]): Route[] {
  const routes: Route[] = [
    {
      match: RUNS,
      body: {
        total_count: runs.length,
        workflow_runs: runs.map((r) => ({
          id: r.id,
          head_branch: r.branch ?? 'main',
          head_sha: r.sha ?? SHA_A,
          status: 'completed',
          conclusion: r.conclusion,
          created_at: iso(r.ago + 0.5),
          run_started_at: iso(r.ago),
          updated_at: iso(r.ago - (r.minutes ?? 10)),
        })),
      },
    },
  ];
  for (const r of runs) {
    if (!r.jobs) continue;
    const jobs = [{ name: '¿Toca actualizar?', conclusion: 'success' }];
    if (r.jobs.build !== null) jobs.push({ name: BUILD_NAME, conclusion: r.jobs.build });
    if (r.jobs.deploy !== null) jobs.push({ name: DEPLOY_NAME, conclusion: r.jobs.deploy });
    if (r.jobs.learn) jobs.push({ name: 'Autoajuste semanal', conclusion: r.jobs.learn });
    routes.push({ match: jobsOf(r.id), body: { total_count: jobs.length, jobs } });
  }
  return routes;
}

const ok = (id: number, ago: number, sha?: string): FakeRun => ({ id, ago, conclusion: 'success', sha, minutes: 15, jobs: { build: 'success', deploy: 'success' } });
const fail = (id: number, ago: number, sha?: string): FakeRun => ({ id, ago, conclusion: 'failure', sha, minutes: 8, jobs: { build: 'failure', deploy: 'skipped' } });
/** Ejecución que la puerta dejó sin compilar: termina en segundos. */
const skip = (id: number, ago: number): FakeRun => ({ id, ago, conclusion: 'success', minutes: 0.5, jobs: { build: 'skipped', deploy: 'skipped' } });

function runGate(event: string, opts: { origen?: string; meta?: string | null; deploy?: string | null; runs?: Route[] } = {}) {
  const dir = tmp.next('gate');
  const routes: Route[] = [
    { match: META, body: opts.meta ?? null },
    { match: DEPLOYS, body: opts.deploy ?? null },
    ...(opts.runs ?? []),
  ];
  const r = runScript(dir, runOf(gateStep), {
    routes,
    env: {
      ...staticEnv(gateStep),
      EVENT_NAME: event,
      ORIGEN: opts.origen ?? '',
      PAGES_OWNER: 'dueno',
      PAGES_REPO: 'repo',
      GH_TOKEN: 'x',
      GITHUB_SHA: SHA_A,
      GITHUB_RUN_ID: '999',
    },
  });
  expect(r.status, r.stderr).toBe(0);
  return { run: r.outputs.run, calls: r.calls.map((c) => c.url), summary: r.summary };
}

const meta = (minutesAgo: number) => JSON.stringify({ generatedAt: iso(minutesAgo) });
const deploys = (sha: string) => JSON.stringify([{ id: 1, sha, environment: 'github-pages' }]);

describe('job gate (puerta de frescura)', () => {
  it('push y ejecución manual (origen manual o sin origen) compilan siempre, sin consultar nada', () => {
    for (const [ev, origen] of [
      ['push', ''],
      ['workflow_dispatch', 'manual'],
      ['workflow_dispatch', ''],
      ['workflow_dispatch', 'LATIDO'],
    ]) {
      const g = runGate(ev, { origen });
      expect(g.run).toBe('true');
      expect(g.calls).toEqual([]);
    }
  });

  it('programada y latido: web reciente del mismo commit → no compila', () => {
    for (const [ev, origen] of [
      ['schedule', ''],
      ['workflow_dispatch', 'latido'],
    ]) {
      const g = runGate(ev, { origen, meta: meta(10), deploy: deploys(SHA_A) });
      expect(g.run).toBe('false');
      expect(g.calls[0]).toMatch(/^https:\/\/dueno\.github\.io\/repo\/data\/meta\.json\?gate=\d+$/);
      expect(g.calls.some((u) => u.includes('/actions/'))).toBe(false);
      expect(g.summary).toContain('mismo-commit, fallos: sin-consultar → compilar: false');
    }
  });

  it('latido: web de 50 min o más → compila (como una programada)', () => {
    const g = runGate('workflow_dispatch', { origen: 'latido', meta: meta(61), deploy: deploys(SHA_A), runs: runsRoutes([ok(5, 70)]) });
    expect(g.run).toBe('true');
    expect(g.summary).toContain('Ejecución latido');
    expect(g.summary).toContain('sin-fallos-recientes');
  });

  it('programada: web reciente pero de otro commit (push cancelado por la concurrencia) → compila', () => {
    const g = runGate('schedule', { meta: meta(10), deploy: deploys(SHA_B) });
    expect(g.run).toBe('true');
    expect(g.summary).toContain('commit-nuevo-aaaaaaa-publicado-bbbbbbb');
  });

  it('programada: si la API de despliegues falla o responde basura, solo cuenta la antigüedad', () => {
    expect(runGate('schedule', { meta: meta(10) }).run).toBe('false');
    expect(runGate('schedule', { meta: meta(10), deploy: '<html>' }).run).toBe('false');
    expect(runGate('schedule', { meta: meta(10), deploy: '[]' }).run).toBe('false');
    expect(runGate('schedule', { meta: meta(10), deploy: JSON.stringify([{ sha: '$(id)' }]) }).run).toBe('false');
  });

  it('programada: web de 50 min o más, ilegible, sin generatedAt, 404 o muy en el futuro → compila', () => {
    expect(runGate('schedule', { meta: meta(55), deploy: deploys(SHA_A) }).run).toBe('true');
    expect(runGate('schedule', { meta: 'no es json', deploy: deploys(SHA_A) }).run).toBe('true');
    expect(runGate('schedule', { meta: '{}', deploy: deploys(SHA_A) }).run).toBe('true');
    expect(runGate('schedule', { meta: 'null', deploy: deploys(SHA_A) }).run).toBe('true');
    expect(runGate('schedule', { deploy: deploys(SHA_A) }).run).toBe('true');
    expect(runGate('schedule', { meta: meta(-120), deploy: deploys(SHA_A) }).run).toBe('true');
  });

  it('meta.json ilegible: compila y lo avisa (el latido, mientras tanto, cuenta desde la última ejecución)', () => {
    const dir = tmp.next('gate-warn');
    const r = runScript(dir, runOf(gateStep), {
      routes: [{ match: META, body: null }, { match: DEPLOYS, body: deploys(SHA_A) }],
      env: { ...staticEnv(gateStep), EVENT_NAME: 'schedule', ORIGEN: '', PAGES_OWNER: 'dueno', PAGES_REPO: 'repo', GH_TOKEN: 'x', GITHUB_SHA: SHA_A, GITHUB_RUN_ID: '999' },
    });
    expect(r.outputs.run).toBe('true');
    expect(r.stdout).toContain('::warning title=meta.json ilegible::');
    expect(runScript(tmp.next('gate-warn'), runOf(gateStep), {
      routes: [{ match: META, body: meta(10) }, { match: DEPLOYS, body: deploys(SHA_A) }],
      env: { ...staticEnv(gateStep), EVENT_NAME: 'schedule', ORIGEN: '', PAGES_OWNER: 'dueno', PAGES_REPO: 'repo', GH_TOKEN: 'x', GITHUB_SHA: SHA_A, GITHUB_RUN_ID: '999' },
    }).stdout).not.toContain('::warning');
  });

  it('programada: ligeramente en el futuro (< 1 h) se trata como reciente', () => {
    expect(runGate('schedule', { meta: meta(-30), deploy: deploys(SHA_A) }).run).toBe('false');
  });
});

describe('job gate: espera exponencial tras fallos (c14)', () => {
  const stale = { meta: meta(90), deploy: deploys(SHA_A) };
  const gate = (runs: FakeRun[], origen = 'latido') => runGate('workflow_dispatch', { origen, ...stale, runs: runsRoutes(runs) });

  it('un fallo reciente del mismo commit → espera 30 min (con 3 min de margen) desde su inicio', () => {
    const g = gate([fail(10, 10), ok(9, 120)]);
    expect(g.run).toBe('false');
    expect(g.summary).toMatch(/espera-tras-1-fallos-10-de-30-min → compilar: false/);
    expect(gate([fail(10, 35), ok(9, 120)]).run).toBe('true');
    expect(gate([fail(10, 28), ok(9, 120)]).run).toBe('true');
    expect(gate([fail(10, 25), ok(9, 120)]).run).toBe('false');
    // También en las programadas (cron de respaldo).
    expect(runGate('schedule', { ...stale, runs: runsRoutes([fail(10, 10)]) }).run).toBe('false');
  });

  it('cuenta los fallos seguidos saltándose las ejecuciones que la puerta dejó sin compilar', () => {
    // 3 fallos → 120 min desde el inicio del último fallo.
    const runs = [skip(20, 20), fail(19, 50), skip(18, 70), fail(17, 100), fail(16, 140), ok(15, 200), fail(14, 260)];
    const g = gate(runs);
    expect(g.run).toBe('false');
    expect(g.summary).toContain('espera-tras-3-fallos-50-de-120-min');
    expect(gate([skip(20, 20), fail(19, 125), fail(17, 170), fail(16, 210), ok(15, 300)]).run).toBe('true');
  });

  it('la espera se dobla con cada fallo y se queda en 6 h como mucho', () => {
    const many = (lastAgo: number, n: number) => Array.from({ length: n }, (_, i) => fail(100 - i, lastAgo + i * 40));
    expect(gate(many(100, 4)).summary).toContain('espera-tras-4-fallos-100-de-240-min');
    const capped = gate(many(300, 7));
    expect(capped.run).toBe('false');
    expect(capped.summary).toContain('espera-tras-5-fallos-300-de-360-min');
    // Deja de mirar al llegar a 5 fallos (tope de la espera): 5 consultas de jobs.
    expect(capped.calls.filter((u) => u.includes('/jobs')).length).toBe(5);
    expect(gate(many(365, 7)).run).toBe('true');
  });

  it('las ejecuciones que solo pasaron la puerta no ocupan sitio: con una cada 30 min durante la espera, se llega a 5 fallos y 6 h', () => {
    // Fallos con la espera completa (30, 60, 120, 240 min entre ellos y luego 6 h) y, entre medias, el latido lanza una
    // ejecución cada 30 min que la puerta termina en segundos (antes llenaban la ventana de 6 y la cuenta se quedaba en 2-3).
    const failsAgo = [100, 340, 460, 520, 550, 910, 1270];
    const agos = new Set(failsAgo);
    for (let a = 130; a < 1300; a += 30) if (![...agos].some((f) => Math.abs(f - a) < 15)) agos.add(a);
    const sorted = [...agos].sort((a, b) => a - b);
    const runs = sorted.map((a, i) => (failsAgo.includes(a) ? fail(5000 - i, a) : skip(5000 - i, a)));
    expect(runs.filter((r) => r.jobs!.build === 'skipped').length).toBeGreaterThan(30);
    const g = gate(runs);
    expect(g.run).toBe('false');
    expect(g.summary).toContain('espera-tras-5-fallos-100-de-360-min');
    // Solo se consultan los jobs de las que pudieron compilar (las 5 fallidas), no los de las omitidas.
    expect(g.calls.filter((u) => u.includes('/jobs')).length).toBe(5);
    expect(gate(runs.map((r) => ({ ...r, ago: r.ago + 262 }))).run).toBe('true');
  });

  it('una ejecución con éxito larga (compiló) sí se consulta y corta la cuenta; una corta no', () => {
    const g = gate([skip(12, 5), fail(11, 20), ok(10, 90), fail(9, 200)]);
    expect(g.run).toBe('false');
    expect(g.summary).toContain('espera-tras-1-fallos-20-de-30-min');
    expect(g.calls.filter((u) => u.includes('/jobs'))).toEqual([expect.stringContaining('/runs/11/jobs'), expect.stringContaining('/runs/10/jobs')]);
  });

  it('un despliegue fallido también cuenta; un fallo solo del autoajuste no', () => {
    const deployFail: FakeRun = { id: 30, ago: 10, conclusion: 'failure', jobs: { build: 'success', deploy: 'failure' } };
    expect(gate([deployFail]).run).toBe('false');
    const learnFail: FakeRun = { id: 31, ago: 10, conclusion: 'failure', jobs: { build: 'success', deploy: 'success', learn: 'failure' } };
    const g = gate([learnFail, fail(29, 50)]);
    expect(g.run).toBe('true');
    expect(g.summary).toContain('sin-fallos-recientes');
    expect(g.calls.filter((u) => u.includes('/jobs')).length).toBe(1);
  });

  it('un job build "cancelled" dentro de una ejecución fallida es un tiempo agotado: cuenta como fallo', () => {
    const timeout: FakeRun = { id: 40, ago: 10, conclusion: 'failure', jobs: { build: 'cancelled', deploy: 'skipped' } };
    expect(gate([timeout]).run).toBe('false');
  });

  it('las ejecuciones canceladas, de otra rama o de otro commit no cuentan (un commit nuevo reinicia la cuenta)', () => {
    const cancelled: FakeRun = { id: 50, ago: 5, conclusion: 'cancelled', jobs: { build: 'failure', deploy: 'skipped' } };
    const otherBranch: FakeRun = { ...fail(51, 8), branch: 'otra' };
    const g = gate([cancelled, otherBranch, ok(49, 60)]);
    expect(g.run).toBe('true');
    expect(g.calls.filter((u) => u.includes('/jobs'))).toEqual([expect.stringContaining('/runs/49/jobs')]);
    const newCommit = gate([fail(60, 10, SHA_B), fail(59, 40, SHA_B)]);
    expect(newCommit.run).toBe('true');
    expect(newCommit.calls.filter((u) => u.includes('/jobs'))).toEqual([]);
  });

  it('sano: basta una consulta de jobs (la última ejecución compiló y publicó)', () => {
    const g = gate([ok(70, 61), fail(69, 120)]);
    expect(g.run).toBe('true');
    expect(g.calls.filter((u) => u.includes('/jobs')).length).toBe(1);
  });

  it('si la API de ejecuciones o de jobs falla o responde basura, se compila (como antes)', () => {
    expect(runGate('workflow_dispatch', { origen: 'latido', ...stale }).run).toBe('true');
    expect(runGate('workflow_dispatch', { origen: 'latido', ...stale, runs: [{ match: RUNS, body: '<html>' }] }).run).toBe('true');
    expect(runGate('workflow_dispatch', { origen: 'latido', ...stale, runs: [{ match: RUNS, body: '{}' }] }).run).toBe('true');
    const noJobs = runGate('workflow_dispatch', { origen: 'latido', ...stale, runs: runsRoutes([{ id: 80, ago: 5, conclusion: 'failure' }]) });
    expect(noJobs.run).toBe('true');
    expect(noJobs.summary).toContain('historial-desconocido');
  });

  it('los nombres de job que usa la espera son los del workflow', () => {
    const env = staticEnv(gateStep);
    expect(env.BUILD_JOB).toBe(BUILD_NAME);
    expect(env.DEPLOY_JOB).toBe(DEPLOY_NAME);
    expect(env.WORKFLOW_FILE).toBe('futstat-daily.yml');
  });

  it('la puerta solo lee: despliegues y Actions', () => {
    expect(jobPermissions(wf, 'gate')).toEqual({ deployments: 'read', actions: 'read' });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Prefiltro del autoajuste
// ---------------------------------------------------------------------------------------------------------------

const tuneStep = stepLines(wf, 'build', { id: 'tune-due' });
const FAILED_RUNS = String.raw`/actions/workflows/futstat-daily\.yml/runs\?status=failure&per_page=50$`;

function runTuneDue(log: string | null, opts: { force?: string; routes?: Route[] } = {}) {
  const dir = tmp.next('tune');
  fs.mkdirSync(path.join(dir, 'data-store', 'learning'), { recursive: true });
  if (log !== null) fs.writeFileSync(path.join(dir, 'data-store', 'learning', 'tuning-log.json'), log);
  const r = runScript(dir, runOf(tuneStep), { routes: opts.routes, env: { ...staticEnv(tuneStep), FUTSTAT_FORCE_TUNE: opts.force ?? 'false', GH_TOKEN: 'x' } });
  expect(r.status, r.stderr).toBe(0);
  return { due: r.outputs.due, summary: r.summary, calls: r.calls.map((c) => c.url) };
}

describe('prefiltro del autoajuste (paso tune-due)', () => {
  const logAt = (daysAgo: number) => JSON.stringify([{ id: 'r', at: new Date(Date.now() - daysAgo * 86_400_000).toISOString() }]);
  const failedRun = (id: number, hoursAgo: number, learn: string | null, build = 'success') => [
    { match: FAILED_RUNS, body: { workflow_runs: [{ id, conclusion: 'failure', created_at: iso(hoursAgo * 60 + 10), updated_at: iso(hoursAgo * 60) }] } },
    {
      match: String.raw`/actions/runs/${id}/jobs\?per_page=50$`,
      body: {
        jobs: [
          { name: BUILD_NAME, conclusion: build },
          ...(learn ? [{ name: 'Autoajuste semanal', conclusion: learn, completed_at: iso(hoursAgo * 60) }] : []),
        ],
      },
    },
  ];

  it('usa el mismo periodo que la regla del script', () => {
    expect(RULE.periodDays).toBe(7);
    expect(runTuneDue(logAt(6.9)).due).toBe('false');
    expect(runTuneDue(logAt(6.6)).due).toBe('false');
    expect(runTuneDue(logAt(7.01)).due).toBe('true');
  });

  it('sin rondas, ilegible o forzado → lanza el job (forzado: sin consultar nada)', () => {
    expect(runTuneDue(null).due).toBe('true');
    expect(runTuneDue('{roto').due).toBe('true');
    const forced = runTuneDue(logAt(1), { force: 'true', routes: failedRun(7, 1, 'failure') });
    expect(forced.due).toBe('true');
    expect(forced.calls).toEqual([]);
    expect(runTuneDue(logAt(1), { force: 'TRUE' }).due).toBe('false');
  });

  it('si el job learn falló en las últimas 24 h no se relanza en cada build (c15)', () => {
    const r = runTuneDue(logAt(8), { routes: failedRun(7, 3, 'failure') });
    expect(r.due).toBe('false');
    expect(r.summary).toContain('último-intento-fallido-hace-3.0-h');
    // Un job que agotó su tiempo, igual.
    expect(runTuneDue(logAt(8), { routes: failedRun(7, 3, 'cancelled') }).due).toBe('false');
    // Más de 24 h: se reintenta.
    expect(runTuneDue(logAt(8), { routes: failedRun(7, 25, 'failure') }).due).toBe('true');
    // La ejecución falló en el build (learn ni se lanzó): no cuenta.
    expect(runTuneDue(logAt(8), { routes: failedRun(7, 3, null, 'failure') }).due).toBe('true');
    expect(runTuneDue(logAt(8), { routes: failedRun(7, 3, 'success') }).due).toBe('true');
  });

  it('fallos posteriores del build o del despliegue no ocultan un fallo de learn de las últimas 24 h', () => {
    // learn falló hace 5,3 h y después fallaron 6 ejecuciones más (build o despliegue): antes solo se miraban las 6 más recientes.
    const later = [0.5, 1, 1.5, 2.5, 3.5, 4.5];
    const runs = [...later.map((h, i) => ({ id: 100 + i, h, learn: null as string | null, build: i % 2 ? 'failure' : 'success' })), { id: 90, h: 5.3, learn: 'failure', build: 'success' }];
    const routes: Route[] = [
      { match: FAILED_RUNS, body: { workflow_runs: runs.map((r) => ({ id: r.id, conclusion: 'failure', created_at: iso(r.h * 60 + 10), updated_at: iso(r.h * 60) })) } },
      ...runs.map((r) => ({
        match: String.raw`/actions/runs/${r.id}/jobs\?per_page=50$`,
        body: { jobs: [{ name: BUILD_NAME, conclusion: r.build }, ...(r.learn ? [{ name: 'Autoajuste semanal', conclusion: r.learn, completed_at: iso(r.h * 60) }] : [])] },
      })),
    ];
    const r = runTuneDue(logAt(8), { routes });
    expect(r.due).toBe('false');
    expect(r.summary).toContain('último-intento-fallido-hace-5.3-h');
    expect(r.calls.filter((u) => u.includes('/jobs')).length).toBe(7);
  });

  it('si la API no responde, se lanza igualmente; si no toca ronda, no se consulta nada', () => {
    const r = runTuneDue(logAt(8));
    expect(r.due).toBe('true');
    expect(r.summary).toContain('historial-desconocido');
    expect(runTuneDue(logAt(2), { routes: failedRun(7, 3, 'failure') }).calls).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Almacén: copias de seguridad, restauración si falta la caché y copia diaria (c13)
// ---------------------------------------------------------------------------------------------------------------

const ARTIFACTS = String.raw`/repos/dueno/repo/actions/artifacts\?per_page=100$`;
const backupsStep = stepLines(wf, 'build', { id: 'backups' });
const restoreStep = stepLines(wf, 'build', { id: 'backup-restore' });
const dailyStep = stepLines(wf, 'build', { id: 'daily' });

interface FakeArtifact {
  id: number;
  name: string;
  created_at: string;
  expired?: boolean;
  branch?: string;
  fork?: boolean;
}
const artifactsBody = (list: FakeArtifact[]) => ({
  total_count: list.length,
  artifacts: list.map((a) => ({
    id: a.id,
    name: a.name,
    expired: a.expired ?? false,
    created_at: a.created_at,
    workflow_run: { id: a.id * 10, repository_id: 1, head_repository_id: a.fork ? 2 : 1, head_branch: a.branch ?? 'main', head_sha: SHA_A },
  })),
});

function runBackups(routes: Route[]) {
  const dir = tmp.next('backups');
  const r = runScript(dir, runOf(backupsStep), { routes, env: { ...staticEnv(backupsStep), GH_TOKEN: 'x' } });
  expect(r.status, r.stderr).toBe(0);
  const tsv = fs.readFileSync(path.join(dir, 'backups.tsv'), 'utf8');
  return { ok: r.outputs.ok, today: r.outputs.today, rows: tsv.trim() ? tsv.trim().split('\n').map((l) => l.split('\t')) : [] };
}

describe('copias de seguridad del almacén', () => {
  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

  it('lista solo copias válidas de main de este repositorio, de la más reciente a la más antigua', () => {
    const r = runBackups([
      {
        match: ARTIFACTS,
        body: artifactsBody([
          { id: 1, name: 'futstat-data-store-100', created_at: `${yesterday}T03:00:00Z` },
          { id: 2, name: 'futstat-data-store-120-2', created_at: `${yesterday}T18:00:00Z` },
          { id: 3, name: 'futstat-data-store-90', created_at: `${yesterday}T01:00:00Z`, expired: true },
          { id: 4, name: 'github-pages', created_at: `${yesterday}T19:00:00Z` },
          { id: 5, name: 'futstat-data-store-130', created_at: `${yesterday}T20:00:00Z`, branch: 'rama' },
          { id: 6, name: 'futstat-data-store-131', created_at: `${yesterday}T21:00:00Z`, fork: true },
          { id: 7, name: 'futstat-data-store-1$(id)', created_at: `${yesterday}T22:00:00Z` },
        ]),
      },
    ]);
    expect(r.ok).toBe('true');
    expect(r.today).toBe('no');
    expect(r.rows.map((x) => x[0])).toEqual(['2', '1']);
    expect(r.rows[0]).toEqual(['2', 'futstat-data-store-120-2', `${yesterday}T18:00:00.000Z`]);
  });

  it('detecta si ya hay una copia de hoy (UTC)', () => {
    const r = runBackups([{ match: ARTIFACTS, body: artifactsBody([{ id: 9, name: 'futstat-data-store-200-1', created_at: `${today}T00:00:01Z` }]) }]);
    expect(r.today).toBe('si');
  });

  it('si la API falla o responde basura: ok=false y lista vacía', () => {
    for (const routes of [[], [{ match: ARTIFACTS, body: '<html>' }], [{ match: ARTIFACTS, body: '{"artifacts":{}}' }]]) {
      const r = runBackups(routes);
      expect(r.ok).toBe('false');
      expect(r.today).toBe('');
      expect(r.rows).toEqual([]);
    }
  });

  it('copia diaria: manual siempre; automática solo si no hay copia de hoy (o no se sabe)', () => {
    const decide = (event: string, origen: string, hasToday: string) => {
      const r = runScript(tmp.next('daily'), runOf(dailyStep), { env: { EVENT_NAME: event, ORIGEN: origen, HAS_TODAY: hasToday } });
      expect(r.status, r.stderr).toBe(0);
      return r.outputs.backup;
    };
    expect(decide('workflow_dispatch', 'manual', 'si')).toBe('true');
    expect(decide('workflow_dispatch', 'latido', 'si')).toBe('false');
    expect(decide('schedule', '', 'si')).toBe('false');
    expect(decide('push', '', 'no')).toBe('true');
    expect(decide('workflow_dispatch', 'latido', '')).toBe('true');
    const upload = stepLines(wf, 'build', { name: 'Guardar copia diaria del almacén (artefacto)' });
    expect(stepField(upload, 'if')).toBe("always() && steps.daily.outputs.backup == 'true'");
    const w = stepWith(upload);
    expect(w.name).toBe('futstat-data-store-${{ github.run_id }}-${{ github.run_attempt }}');
    expect(w['retention-days']).toBe('35');
    expect(w.path.split('\n')).toEqual(['futstat/data-store/*.json', 'futstat/data-store/ledger/**', 'futstat/data-store/learning/**']);
  });
});

/** Zip con los archivos dados (ruta relativa → contenido), como el artefacto de upload-artifact. */
function makeZip(dir: string, name: string, files: Record<string, string>): string {
  const src = path.join(dir, `${name}-src`);
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(src, rel)), { recursive: true });
    fs.writeFileSync(path.join(src, rel), content);
  }
  const zip = path.join(dir, `${name}.zip`);
  const r = spawnSync('zip', ['-q', '-r', zip, '.'], { cwd: src, encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
  return zip;
}

/** `npx tsx scripts/check-store.ts check data-store` falso: falla si la copia trae el marcador «roto». */
const NPX_STUB = `#!/usr/bin/env bash
echo "npx $*" >> "$RUNNER_TEMP/npx.log"
[ "$*" = "tsx scripts/check-store.ts check data-store" ] || exit 2
[ ! -e data-store/roto ] || exit 1
echo "Almacén correcto"
`;

const STORE_CACHES = String.raw`/repos/dueno/repo/actions/caches\?key=futstat-store-&per_page=100$`;

function runRestore(opts: { listOk: string; rows: [number, string, string][]; zips?: Record<number, string | null>; caches?: unknown }) {
  const dir = tmp.next('restore');
  fs.writeFileSync(path.join(dir, 'backups.tsv'), opts.rows.map((r) => r.join('\t') + '\n').join(''));
  const routes: Route[] = Object.entries(opts.zips ?? {}).map(([id, file]) =>
    file ? { match: String.raw`/actions/artifacts/${id}/zip$`, file } : { match: String.raw`/actions/artifacts/${id}/zip$`, body: null },
  );
  // Por defecto, la caché de verdad no existe (lista vacía).
  routes.push({ match: STORE_CACHES, body: opts.caches === undefined ? { total_count: 0, actions_caches: [] } : opts.caches });
  const r = runScript(dir, runOf(restoreStep), { routes, bin: { npx: NPX_STUB }, env: { ...staticEnv(restoreStep), GH_TOKEN: 'x', LIST_OK: opts.listOk } });
  return { ...r, dir, store: path.join(dir, 'data-store') };
}

describe('restauración del almacén cuando la caché no devuelve nada (paso backup-restore)', () => {
  it('solo se ejecuta si fallan la restauración de la caché y su reintento', () => {
    expect(stepField(restoreStep, 'if')).toBe(
      "steps.restore-store.outputs.cache-matched-key == '' && steps.restore-store-retry.outputs.cache-matched-key == ''",
    );
    expect(stepField(stepLines(wf, 'build', { id: 'restore-store-retry' }), 'if')).toBe("steps.restore-store.outputs.cache-matched-key == ''");
    // Pausa antes del reintento (un fallo pasajero del servicio suele durar más que los reintentos internos).
    const pause = stepLines(wf, 'build', { name: 'Esperar antes de reintentar la restauración' });
    expect(stepField(pause, 'if')).toBe("steps.restore-store.outputs.cache-matched-key == ''");
    expect(stepField(pause, 'run')).toBe('sleep 45');
    expect(jobPermissions(wf, 'build')).toEqual({ contents: 'read', actions: 'read' });
  });

  it('si la caché sigue existiendo (fallo del servicio) o no se puede comprobar: falla sin restaurar ninguna copia', () => {
    const rows: [number, string, string][] = [[22, 'futstat-data-store-300-1', '2026-12-03T00:20:00.000Z']];
    const present = runRestore({
      listOk: 'true',
      rows,
      caches: { total_count: 2, actions_caches: [{ key: 'futstat-store-777-1-b', ref: 'refs/heads/main' }, { key: 'futstat-store-777-1', ref: 'refs/heads/main' }] },
    });
    expect(present.status).toBe(1);
    expect(present.stdout).toContain('::error title=Caché del almacén no disponible::');
    expect(present.stdout).toContain('hay 2 cachés futstat-store-');
    expect(present.calls.some((c) => c.url.includes('/artifacts/'))).toBe(false);
    expect(fs.existsSync(present.store)).toBe(false);
    for (const caches of [null, '<html>', '{"actions_caches":{}}']) {
      const r = runRestore({ listOk: 'true', rows, caches });
      expect(r.status).toBe(1);
      expect(r.stdout).toContain('::error title=Caché del almacén no disponible::');
      expect(r.calls.some((c) => c.url.includes('/artifacts/'))).toBe(false);
    }
    // Las cachés de otras ramas no cuentan (esta ejecución no las restauraría).
    const other = runRestore({ listOk: 'true', rows: [], caches: { actions_caches: [{ key: 'futstat-store-1-1', ref: 'refs/heads/otra' }, { key: 'otra-cosa', ref: 'refs/heads/main' }] } });
    expect(other.status).toBe(0);
    expect(other.stdout).toContain('::warning title=Almacén vacío: se empieza de cero::');
  });

  it('restaura la copia más reciente que pasa check-store (con ledger/ y learning/), descartando una dañada', () => {
    const dir = tmp.next('zips');
    const bad = makeZip(dir, 'bad', { 'laliga.json': '{}', roto: '' });
    const good = makeZip(dir, 'good', {
      'laliga.json': '{"bueno":1}',
      'ledger/2026-12.json': '{"version":1,"records":{}}',
      'learning/tuning-log.json': '[]',
    });
    const r = runRestore({
      listOk: 'true',
      rows: [
        [22, 'futstat-data-store-300-1', '2026-12-03T00:20:00.000Z'],
        [21, 'futstat-data-store-290-1', '2026-12-02T00:15:00.000Z'],
      ],
      zips: { 22: bad, 21: good },
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain('::warning title=Copia de seguridad descartada::');
    expect(r.stdout).toContain('se ha restaurado la copia futstat-data-store-290-1 (2026-12-02T00:15:00.000Z)');
    expect(fs.readFileSync(path.join(r.store, 'laliga.json'), 'utf8')).toBe('{"bueno":1}');
    expect(fs.existsSync(path.join(r.store, 'ledger', '2026-12.json'))).toBe(true);
    expect(fs.existsSync(path.join(r.store, 'learning', 'tuning-log.json'))).toBe(true);
    expect(fs.existsSync(path.join(r.store, 'roto'))).toBe(false);
    expect(r.summary).toContain('restaurado desde la copia de seguridad futstat-data-store-290-1');
    expect(r.calls.map((c) => c.url)).toEqual([
      // Primero comprueba que la caché de verdad no existe (no es un fallo pasajero del servicio).
      'https://api.github.com/repos/dueno/repo/actions/caches?key=futstat-store-&per_page=100',
      'https://api.github.com/repos/dueno/repo/actions/artifacts/22/zip',
      'https://api.github.com/repos/dueno/repo/actions/artifacts/21/zip',
    ]);
  });

  it('sin ninguna copia (primera ejecución): sigue con el almacén vacío y un aviso bien visible', () => {
    const r = runRestore({ listOk: 'true', rows: [] });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('::warning title=Almacén vacío: se empieza de cero::');
    expect(fs.existsSync(r.store)).toBe(false);
  });

  it('si no se puede consultar la lista, o ninguna de las 3 copias más recientes sirve: falla sin dejar almacén', () => {
    const unknown = runRestore({ listOk: 'false', rows: [[1, 'futstat-data-store-1', '2026-12-01T00:00:00.000Z']] });
    expect(unknown.status).toBe(1);
    expect(unknown.stdout).toContain('::error title=Sin caché del almacén::');
    expect(unknown.calls.map((c) => c.url)).toEqual(['https://api.github.com/repos/dueno/repo/actions/caches?key=futstat-store-&per_page=100']);

    const dir = tmp.next('zips');
    const onlyLedger = makeZip(dir, 'only-ledger', { '2026-12.json': '{"version":1,"records":{}}' });
    const r = runRestore({
      listOk: 'true',
      rows: [
        [4, 'futstat-data-store-4', '2026-12-04T00:00:00.000Z'],
        [3, 'futstat-data-store-3', '2026-12-03T00:00:00.000Z'],
        [2, 'futstat-data-store-2', '2026-12-02T00:00:00.000Z'],
        [1, 'futstat-data-store-1', '2026-12-01T00:00:00.000Z'],
      ],
      zips: { 4: null, 3: path.join(dir, 'no-existe.zip'), 2: null, 1: onlyLedger },
    });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('::error title=Copias de seguridad inservibles::');
    expect(r.calls.filter((c) => c.url.includes('/artifacts/')).length).toBe(3);
    expect(fs.existsSync(r.store)).toBe(false);
  });

  it('una copia sin almacenes de competición en la raíz no se da por buena', () => {
    const dir = tmp.next('zips');
    const onlyLedger = makeZip(dir, 'only-ledger', { 'ledger/2026-12.json': '{"version":1,"records":{}}' });
    const r = runRestore({ listOk: 'true', rows: [[5, 'futstat-data-store-5', '2026-12-04T00:00:00.000Z']], zips: { 5: onlyLedger } });
    expect(r.status).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Claves de caché: registro solo de builds publicados (c18) y learn en cualquier intento (c16)
// ---------------------------------------------------------------------------------------------------------------

/** Sustituye ${{ a.b.c }} por su valor en `ctx`; solo se admiten referencias simples (sin operadores). */
function evalRefs(expr: string, ctx: Record<string, string>): string {
  return expr.replace(/\$\{\{\s*([^}]*?)\s*\}\}/g, (_, ref: string) => {
    if (!/^[\w.-]+$/.test(ref)) throw new Error(`expresión no simple: ${ref}`);
    if (!(ref in ctx)) throw new Error(`referencia desconocida: ${ref}`);
    return ctx[ref];
  });
}

/** Semántica de actions/cache restore: clave exacta; si no, la más reciente con `key` como prefijo; luego restore-keys. */
function restoreCache(caches: string[], key: string, restoreKeys: string[] = []): string | undefined {
  if (caches.includes(key)) return key;
  for (const prefix of [key, ...restoreKeys]) {
    const hit = [...caches].reverse().find((c) => c.startsWith(prefix));
    if (hit) return hit;
  }
  return undefined;
}

function runKeyStep(job: string, id: string, runId: number, attempt: number) {
  const r = runScript(tmp.next('key'), runBlock(wf, job, id), { env: { RUN_ID: String(runId), RUN_ATTEMPT: String(attempt) } });
  expect(r.status, r.stderr).toBe(0);
  return r.outputs;
}

describe('claves de caché del almacén', () => {
  const restore = stepWith(stepLines(wf, 'build', { id: 'restore-store' }));
  const save9 = stepWith(stepLines(wf, 'build', { name: 'Guardar caché del almacén de datos' }));
  const saveBuilt = stepWith(stepLines(wf, 'build', { id: 'save-after-build' }));
  const promoteRestore = stepWith(stepLines(wf, 'promote', { name: 'Recuperar el almacén de este build' }));
  const promoteSave = stepWith(stepLines(wf, 'promote', { name: 'Guardar el almacén publicado (clave -b)' }));
  const learnRestore = stepWith(stepLines(wf, 'learn', { id: 'restore-built' }));
  const learnSave = stepWith(stepLines(wf, 'learn', { name: 'Guardar caché del almacén con la ronda' }));

  /** Simula una ejecución (o un relanzamiento parcial) y devuelve las cachés guardadas. */
  function simulate(caches: string[], runId: number, plan: { build?: number; deploy: boolean; promote?: number; learn?: number }, carried: Record<string, string> = {}) {
    const ctx: Record<string, string> = { 'github.run_id': String(runId), ...carried };
    let restored: string | undefined;
    if (plan.build) {
      ctx['github.run_attempt'] = String(plan.build);
      restored = restoreCache(caches, evalRefs(restore.key, ctx), restore['restore-keys'].split('\n'));
      caches.push(evalRefs(save9.key, ctx));
      const built = runKeyStep('build', 'built', runId, plan.build);
      ctx['steps.built.outputs.key'] = built.key;
      caches.push(evalRefs(saveBuilt.key, ctx));
      ctx['needs.build.outputs.built-key'] = evalRefs(jobOutputs(wf, 'build')['built-key'], ctx);
    }
    let learnRestored: string | undefined;
    if (plan.deploy && plan.promote) {
      ctx['github.run_attempt'] = String(plan.promote);
      const key = evalRefs(promoteRestore.key, ctx);
      if (!caches.includes(key)) throw new Error(`promote: falta ${key}`);
      const out = runKeyStep('promote', 'key', runId, plan.promote);
      ctx['steps.key.outputs.key'] = out.key;
      caches.push(evalRefs(promoteSave.key, ctx));
      ctx['needs.promote.outputs.store-key'] = evalRefs(jobOutputs(wf, 'promote')['store-key'], ctx);
    }
    if (plan.deploy && plan.learn) {
      ctx['github.run_attempt'] = String(plan.learn);
      learnRestored = restoreCache(caches, evalRefs(learnRestore.key, ctx));
      caches.push(evalRefs(learnSave.key, ctx));
    }
    return { restored, learnRestored, ctx };
  }

  it('la siguiente ejecución nunca restaura el almacén tras el build que no se publicó (prefijo distinto)', () => {
    expect(restore['restore-keys']).toBe('futstat-store-');
    const caches = ['futstat-store-90-1-b'];
    simulate(caches, 100, { build: 1, deploy: false });
    expect(caches).toEqual(['futstat-store-90-1-b', 'futstat-store-100-1', 'futstat-built-100-1']);
    const next = simulate(caches, 101, { build: 1, deploy: true, promote: 1 });
    expect(next.restored).toBe('futstat-store-100-1');
  });

  it('ejecución normal: promote guarda -b con el almacén del build y learn lo restaura exactamente', () => {
    const caches = ['futstat-store-90-1-b'];
    const r = simulate(caches, 100, { build: 1, deploy: true, promote: 1, learn: 1 });
    expect(r.restored).toBe('futstat-store-90-1-b');
    expect(caches).toEqual(['futstat-store-90-1-b', 'futstat-store-100-1', 'futstat-built-100-1', 'futstat-store-100-1-b', 'futstat-store-100-1-t']);
    expect(r.learnRestored).toBe('futstat-store-100-1-b');
    expect(simulate(caches, 101, { build: 1, deploy: false }).restored).toBe('futstat-store-100-1-t');
  });

  it('«Re-run failed jobs» tras fallar el despliegue, o relanzar solo learn: encuentra el almacén en cualquier intento', () => {
    const caches: string[] = [];
    const first = simulate(caches, 100, { build: 1, deploy: false });
    // Intento 2: build no se repite (sus salidas se conservan); deploy, promote y learn sí.
    const carried = { 'needs.build.outputs.built-key': first.ctx['needs.build.outputs.built-key'] };
    const second = simulate(caches, 100, { deploy: true, promote: 2, learn: 2 }, carried);
    expect(second.learnRestored).toBe('futstat-store-100-2-b');
    // Intento 3: solo learn (las salidas de promote son las del intento 2).
    const third = simulate(caches, 100, { deploy: true, learn: 3 }, { 'needs.promote.outputs.store-key': second.ctx['needs.promote.outputs.store-key'] });
    expect(third.learnRestored).toBe('futstat-store-100-2-b');
    expect(caches.filter((c) => c.endsWith('-t'))).toEqual(['futstat-store-100-2-t', 'futstat-store-100-3-t']);
  });

  it('promote solo tras un despliegue correcto y con un almacén del build; learn depende de promote', () => {
    const promote = jobBlock(wf, 'promote');
    expect(promote).toMatch(/\n {4}needs: \[build, deploy\]\n/);
    expect(promote).toMatch(/\n {4}if: github\.ref == 'refs\/heads\/main' && needs\.build\.outputs\.built-key != ''\n/);
    expect(promoteRestore['fail-on-cache-miss']).toBe('true');
    expect(jobPermissions(wf, 'promote')).toEqual({ actions: 'read' });
    expect(stepField(stepLines(wf, 'build', { id: 'built' }), 'if')).toBe("steps.store-check-after.outcome == 'success'");
    expect(stepField(stepLines(wf, 'build', { id: 'tune-due' }), 'if')).toBe("steps.save-after-build.outcome == 'success'");
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Comprobación «¿sigue siendo el almacén más reciente?» (promote y learn)
// ---------------------------------------------------------------------------------------------------------------

const CACHES = String.raw`/repos/dueno/repo/actions/caches\?key=futstat-store-&ref=refs/heads/main&sort=created_at&direction=desc&per_page=10$`;

describe('promote y learn no hacen retroceder el almacén al relanzarse tarde', () => {
  const promoteGuard = runBlock(wf, 'promote', 'newest');
  const learnGuard = runBlock(wf, 'learn', 'newest');
  const cache = (key: string, minutesAgo: number, ref = 'refs/heads/main') => ({ id: Math.round(minutesAgo), key, ref, created_at: iso(minutesAgo) });
  const recent = String(Math.floor(Date.now() / 1000) - 5 * 60);
  const old = String(Math.floor(Date.now() / 1000) - 3 * 3600);
  /** Inicio del build de esta ejecución (por defecto, hace 20 min). */
  const started20 = String(Math.floor(Date.now() / 1000) - 20 * 60);
  const guard = (body: unknown, stamp: string, started = started20) => {
    const r = runScript(tmp.next('guard'), promoteGuard, {
      routes: [{ match: CACHES, body }],
      env: { GH_TOKEN: 'x', OWN_PREFIX: 'futstat-store-500-', STAMP: stamp, STARTED: started, MAX_AGE_MINUTES: '30' },
    });
    expect(r.status, r.stderr).toBe(0);
    return { ok: r.outputs.ok, out: r.stdout };
  };

  it('es la misma comprobación en los dos jobs', () => {
    expect(learnGuard).toBe(promoteGuard);
    for (const job of ['promote', 'learn']) expect(stepLines(wf, job, { id: 'newest' }).join('\n')).toContain('STARTED: ${{ needs.build.outputs.started-at }}');
    expect(jobOutputs(wf, 'build')['started-at']).toBe('${{ steps.started.outputs.at }}');
    const startedStep = stepLines(wf, 'build', { id: 'started' });
    expect(stepField(startedStep, 'run')).toBe('echo "at=$(date -u +%s)" >> "$GITHUB_OUTPUT"');
    // Va después del checkout (los run del job se ejecutan dentro de futstat/).
    const build = jobBlock(wf, 'build');
    expect(build.indexOf('id: started')).toBeGreaterThan(build.indexOf('uses: actions/checkout@'));
    expect(stepField(stepLines(wf, 'learn', { name: 'Guardar caché del almacén con la ronda' }), 'if')).toBe("steps.newest.outputs.ok == 'true'");
    expect(stepField(stepLines(wf, 'promote', { name: 'Guardar el almacén publicado (clave -b)' }), 'if')).toBe("steps.key.outcome == 'success'");
    expect(stepField(stepLines(wf, 'promote', { id: 'key' }), 'if')).toBe("steps.newest.outputs.ok == 'true'");
  });

  it('guarda si la caché más reciente es de esta ejecución (o no hay ninguna)', () => {
    expect(guard({ actions_caches: [cache('futstat-store-500-1', 2), cache('futstat-store-499-1-b', 70)] }, old).ok).toBe('true');
    // Desordenada: manda created_at.
    expect(guard({ actions_caches: [cache('futstat-store-499-1-b', 70), cache('futstat-store-500-2-b', 1)] }, old).ok).toBe('true');
    expect(guard({ actions_caches: [] }, old).ok).toBe('true');
  });

  it('no guarda si ya hay un almacén más reciente de otra ejecución (relanzamiento tardío)', () => {
    const r = guard({ actions_caches: [cache('futstat-store-501-1', 5), cache('futstat-store-500-1', 600)] }, recent);
    expect(r.ok).toBe('false');
    expect(r.out).toContain('::warning title=Almacén no guardado::Ya hay un almacén más reciente de otra ejecución (futstat-store-501-1)');
    // 5000 no es 500 (el prefijo termina en guion).
    expect(guard({ actions_caches: [cache('futstat-store-5000-1', 1), cache('futstat-store-500-1', 9)] }, recent).ok).toBe('false');
    // Las cachés de otras ramas no cuentan.
    expect(guard({ actions_caches: [cache('futstat-store-501-1', 1, 'refs/heads/otra'), cache('futstat-store-500-1', 9)] }, old).ok).toBe('true');
    // Relanzado horas después: la otra caché es posterior al inicio de este build.
    expect(guard({ actions_caches: [cache('futstat-store-501-1-b', 60), cache('futstat-store-500-1', 300)] }, old, String(Math.floor(Date.now() / 1000) - 5 * 3600)).ok).toBe('false');
  });

  it('si falta la caché del paso 9 de esta ejecución, una caché anterior al inicio del build no impide guardar', () => {
    // La más reciente es la -b de la ejecución anterior (de hace 70 min); este build empezó hace 20 min.
    const r = guard({ actions_caches: [cache('futstat-store-499-1-b', 70), cache('futstat-store-499-1', 85)] }, recent);
    expect(r.ok).toBe('true');
    expect(r.out).toContain('La caché más reciente (futstat-store-499-1-b) es anterior al inicio de este build: se guarda.');
    // Sin hora de inicio válida: como antes, no se guarda.
    for (const started of ['', 'x', '1$(id)']) {
      expect(guard({ actions_caches: [cache('futstat-store-499-1-b', 70)] }, recent, started).ok).toBe('false');
    }
  });

  it('si la API no responde: solo guarda un almacén de hace menos de 30 min', () => {
    expect(guard(null, recent).ok).toBe('true');
    expect(guard('<html>', recent).ok).toBe('true');
    expect(guard(null, old).ok).toBe('false');
    expect(guard(null, '').ok).toBe('false');
    expect(guard(null, '1$(id)').ok).toBe('false');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Job learn: visible si falla (c15) y con tiempos acotados
// ---------------------------------------------------------------------------------------------------------------

describe('job learn', () => {
  const learn = jobBlock(wf, 'learn');

  it('después de publicar y de promote, solo en main, sin continue-on-error y con permisos de lectura', () => {
    expect(learn).toMatch(/\n {4}needs: \[build, deploy, promote\]\n/);
    expect(learn).toMatch(
      /\n {4}if: github\.ref == 'refs\/heads\/main' && needs\.build\.outputs\.tune-due == 'true' && needs\.promote\.outputs\.store-key != ''\n/,
    );
    expect(learn).not.toMatch(/continue-on-error/);
    expect(jobPermissions(wf, 'learn')).toEqual({ contents: 'read', actions: 'read' });
    expect(/\n {4}timeout-minutes: (\d+)\n/.exec(learn)?.[1]).toBe('35');
    expect(stepField(stepLines(wf, 'learn', { id: 'tune' }), 'timeout-minutes')).toBe('20');
    expect(stepWith(stepLines(wf, 'learn', { id: 'restore-built' })).key).toBe('${{ needs.promote.outputs.store-key }}');
  });

  it('si falta el almacén, el job falla en rojo (no termina en verde sin hacer nada)', () => {
    const miss = stepLines(wf, 'learn', { name: 'Fallar si falta el almacén' });
    expect(stepField(miss, 'if')).toBe("steps.restore-built.outputs.cache-hit != 'true'");
    const r = runScript(tmp.next('miss'), runOf(miss), { env: { STORE_KEY: 'futstat-store-1-1-b' } });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('::error title=Autoajuste sin almacén::');
  });

  it('el paso tune escribe el resumen y devuelve el código de learn:tune también cuando falla', () => {
    const script = runBlock(wf, 'learn', 'tune');
    const npm = (code: number) => `#!/usr/bin/env bash
echo "npm $*" >> "$RUNNER_TEMP/npm.log"
echo "Autoajuste r-x: sin cambios"
exit ${code}
`;
    for (const [code, force] of [
      [0, 'false'],
      [3, 'false'],
      [0, 'true'],
    ] as const) {
      const dir = tmp.next('tune-step');
      const r = runScript(dir, script, { bin: { npm: npm(code) }, env: { FUTSTAT_FORCE_TUNE: force } });
      expect(r.status).toBe(code);
      expect(r.summary).toContain('### Autoajuste');
      expect(r.summary).toContain('Autoajuste r-x: sin cambios');
      expect(r.summary.includes('El autoajuste falló (código 3)')).toBe(code === 3);
      expect(fs.readFileSync(path.join(dir, 'npm.log'), 'utf8').trim()).toBe(force === 'true' ? 'npm run learn:tune -- --force' : 'npm run learn:tune');
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Job latido: reactiva la cadena del latido sin depender de su cron
// ---------------------------------------------------------------------------------------------------------------

describe('job latido (reactivar la cadena si está parada)', () => {
  const step = stepLines(wf, 'latido', { id: 'revive' });
  const WF = String.raw`/repos/dueno/repo/actions/workflows/futstat-heartbeat\.yml$`;
  const HB_RUNS = String.raw`/repos/dueno/repo/actions/workflows/futstat-heartbeat\.yml/runs\?per_page=20$`;
  const HB_DISPATCH = String.raw`/repos/dueno/repo/actions/workflows/futstat-heartbeat\.yml/dispatches$`;
  const revive = (routes: Route[]) => {
    const r = runScript(tmp.next('revive'), runOf(step), { routes, env: { ...staticEnv(step), GH_TOKEN: 'x' } });
    expect(r.status, r.stderr).toBe(0);
    return { ...r, posts: r.calls.filter((c) => c.method === 'POST') };
  };
  const hbRuns = (...status: string[]) => ({ workflow_runs: status.map((st, i) => ({ id: 10 + i, status: st })) });

  it('sin ningún latido en cola o en curso: lanza uno en main', () => {
    const r = revive([{ match: WF, body: { state: 'active' } }, { match: HB_RUNS, body: hbRuns('completed', 'completed') }, { match: HB_DISPATCH, method: 'POST', body: '' }]);
    expect(r.posts).toHaveLength(1);
    expect(r.posts[0].url).toBe('https://api.github.com/repos/dueno/repo/actions/workflows/futstat-heartbeat.yml/dispatches');
    expect(JSON.parse(r.posts[0].data!)).toEqual({ ref: 'main' });
    expect(r.stdout).toContain('::notice title=Latido reactivado::');
  });

  it('con un latido vivo, con el workflow desactivado o sin API: no lanza nada y no falla', () => {
    for (const st of ['in_progress', 'queued', 'pending', 'waiting']) {
      expect(revive([{ match: WF, body: { state: 'active' } }, { match: HB_RUNS, body: hbRuns('completed', st) }, { match: HB_DISPATCH, method: 'POST', body: '' }]).posts).toEqual([]);
    }
    const off = revive([{ match: WF, body: { state: 'disabled_manually' } }, { match: HB_RUNS, body: hbRuns() }, { match: HB_DISPATCH, method: 'POST', body: '' }]);
    expect(off.posts).toEqual([]);
    expect(off.calls).toHaveLength(1);
    for (const routes of [[], [{ match: WF, body: { state: 'active' } }], [{ match: WF, body: { state: 'active' } }, { match: HB_RUNS, body: '<html>' }]] as Route[][]) {
      const r = revive([...routes, { match: HB_DISPATCH, method: 'POST', body: '' }]);
      expect(r.posts).toEqual([]);
      expect(r.stdout).toContain('::warning title=Latido sin comprobar::');
    }
    const failed = revive([{ match: WF, body: { state: 'active' } }, { match: HB_RUNS, body: hbRuns() }, { match: HB_DISPATCH, method: 'POST', body: null }]);
    expect(failed.stdout).toContain('::warning title=Latido parado::');
  });

  it('solo en main, permisos mínimos, sin checkout y sin depender de los otros jobs', () => {
    const job = jobBlock(wf, 'latido');
    expect(job).toMatch(/\n {4}if: github\.ref == 'refs\/heads\/main'\n/);
    expect(job).not.toMatch(/needs:|uses:|checkout/);
    expect(jobPermissions(wf, 'latido')).toEqual({ actions: 'write' });
    expect(staticEnv(step)).toMatchObject({ HEARTBEAT_WORKFLOW: 'futstat-heartbeat.yml', CHAIN_REF: 'main' });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Disparadores e invariantes de seguridad (los dos workflows)
// ---------------------------------------------------------------------------------------------------------------

/** Actions (y SHA) ya usadas en el repositorio antes de esta revisión. */
const PINNED = new Set([
  'actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09',
  'actions/setup-node@a0853c24544627f65ddf259abe73b1d18a591444',
  'actions/cache/restore@caa296126883cff596d87d8935842f9db880ef25',
  'actions/cache/save@caa296126883cff596d87d8935842f9db880ef25',
  'actions/upload-artifact@b7c566a772e6b6bfb58ed0dc250532a479d7789f',
  'actions/upload-pages-artifact@fc324d3547104276b827a68afc52ff2a11cc49c9',
  'actions/configure-pages@45bfe0192ca1faeb007ade9deae92b16b8254a0d',
  'actions/deploy-pages@368f82528645a54fb793d4d04e342629a3f51346',
]);

describe('disparadores', () => {
  it('cron de respaldo cada 2 h (la cadencia la marca el latido) y entrada origen manual|latido', () => {
    expect([...wf.text.matchAll(/^\s+- cron: '([^']+)'/gm)].map((m) => m[1])).toEqual(['17 */2 * * *']);
    expect(wf.text).toMatch(
      /\n {6}origen:\n {8}description: .+\n {8}type: choice\n {8}options:\n {10}- manual\n {10}- latido\n {8}default: manual\n/,
    );
    expect(wf.text).toMatch(/\n {6}force_tune:\n/);
  });

  it('la concurrencia nunca cancela una publicación en curso', () => {
    expect(wf.text).toMatch(/\nconcurrency:\n {2}group: futstat-pages\n {2}cancel-in-progress: false\n/);
  });
});

describe('invariantes de seguridad', () => {
  for (const name of ['futstat-daily.yml', 'futstat-heartbeat.yml']) {
    const w = loadWorkflow(name);

    it(`${name}: actions fijadas a un SHA completo ya usado en el repositorio`, () => {
      const uses = [...w.text.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].map((m) => m[1]);
      for (const u of uses) {
        expect(u).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
        expect(PINNED.has(u), u).toBe(true);
      }
      if (name === 'futstat-daily.yml') expect(uses.length).toBeGreaterThan(5);
      else expect(uses).toEqual([]);
    });

    it(`${name}: ningún bloque run: interpola \${{ }}`, () => {
      const { lines } = w;
      let blocks = 0;
      for (let i = 0; i < lines.length; i++) {
        if (!/^ {8,}run:|^ {6,}- run:/.test(lines[i])) continue;
        blocks++;
        const base = lines[i].length - lines[i].trimStart().length;
        if (lines[i].includes('${{')) throw new Error(`línea ${i + 1}: ${lines[i]}`);
        for (let k = i + 1; k < lines.length && (!lines[k].trim() || lines[k].length - lines[k].trimStart().length > base); k++) {
          expect(lines[k], `línea ${k + 1}`).not.toContain('${{');
        }
      }
      expect(blocks).toBeGreaterThan(2);
    });

    it(`${name}: sin permisos por defecto y cada job declara los suyos`, () => {
      expect(w.text).toMatch(/^permissions: \{\}$/m);
      for (const job of jobNames(w)) {
        const perms = jobPermissions(w, job);
        expect(Object.keys(perms).length, job).toBeGreaterThan(0);
        for (const [scope, level] of Object.entries(perms)) {
          if (level === 'write') expect(['deploy:pages', 'deploy:id-token', 'beat:actions', 'latido:actions'], `${job}:${scope}`).toContain(`${job}:${scope}`);
        }
      }
    });
  }

  it('futstat-daily.yml: permisos exactos de deploy', () => {
    expect(jobPermissions(wf, 'deploy')).toEqual({ pages: 'write', 'id-token': 'write' });
    expect(jobNames(wf)).toEqual(['gate', 'build', 'deploy', 'promote', 'learn', 'latido']);
  });
});
