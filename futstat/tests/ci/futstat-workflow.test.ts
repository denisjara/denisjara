/**
 * Workflow de publicación (.github/workflows/futstat-daily.yml), revisión adversarial de CI:
 *  - la puerta (job "gate") se ejecuta de verdad con un `curl` simulado: antigüedad de meta.json (vacío, ilegible,
 *    en el futuro, 404) y, con la web reciente, commit desplegado distinto del actual (push cancelado por la
 *    concurrencia mientras otra ejecución compilaba → hay que compilar);
 *  - el prefiltro del autoajuste usa la misma regla de 7 días que el script (con 6,5 lanzaba cada hora un job vacío);
 *  - copia semanal con ventana de 6 h (GitHub se salta muchos disparos);
 *  - invariantes de seguridad: actions fijadas a SHA, sin `${{ }}` dentro de `run:`, permisos mínimos y
 *    el job "learn" nunca bloquea la publicación.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { RULE } from '../../pipeline/learning/autotune';

const WORKFLOW = path.resolve(__dirname, '../../../.github/workflows/futstat-daily.yml');
const text = fs.readFileSync(WORKFLOW, 'utf8');
const lines = text.split('\n');
const indentOf = (l: string) => l.length - l.trimStart().length;

/** Bloque `run: |` del paso con `id: <id>` (sin la sangría común). */
function runBlock(id: string): string {
  const i = lines.findIndex((l) => l.trim() === `id: ${id}`);
  if (i < 0) throw new Error(`paso ${id} no encontrado`);
  let j = i + 1;
  while (j < lines.length && lines[j].trim() !== 'run: |') j++;
  const base = indentOf(lines[j]);
  const body: string[] = [];
  for (let k = j + 1; k < lines.length; k++) {
    const l = lines[k];
    if (l.trim() && indentOf(l) <= base) break;
    body.push(l.slice(base + 2));
  }
  return body.join('\n');
}

/** Bloque YAML de un job (desde «  <job>:» hasta el siguiente job). */
function jobBlock(job: string): string {
  const i = lines.findIndex((l) => l === `  ${job}:`);
  if (i < 0) throw new Error(`job ${job} no encontrado`);
  const out: string[] = [];
  for (let k = i + 1; k < lines.length; k++) {
    if (/^ {2}[a-z][\w-]*:\s*$/.test(lines[k])) break;
    out.push(lines[k]);
  }
  return out.join('\n');
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'futstat-wf-'));
afterAll(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
let seq = 0;

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

/** `curl` falso: meta.json → $STUB_META (o 404 si no existe); deployments → $STUB_DEPLOY (o error). */
const CURL_STUB = `#!/usr/bin/env bash
out=""; url=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -H|--max-time|--retry|--retry-delay) shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
echo "$url" >> "$STUB_LOG"
case "$url" in
  *"/deployments?"*) [ -n "\${STUB_DEPLOY+x}" ] || exit 22; printf '%s' "$STUB_DEPLOY" ;;
  *"/data/meta.json"*) [ -n "\${STUB_META+x}" ] || exit 22; printf '%s' "$STUB_META" > "$out" ;;
  *) exit 6 ;;
esac
`;

function runGate(event: string, stub: { meta?: string; deploy?: string }) {
  const dir = path.join(tmpRoot, `gate-${++seq}`);
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'bin', 'curl'), CURL_STUB, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'gate.sh'), runBlock('decide'));
  const env: Record<string, string> = {
    PATH: `${path.join(dir, 'bin')}:${process.env.PATH ?? ''}`,
    EVENT_NAME: event,
    PAGES_OWNER: 'dueno',
    PAGES_REPO: 'repo',
    MIN_INTERVAL_MINUTES: '50',
    GH_TOKEN: 'x',
    GITHUB_API_URL: 'https://api.github.com',
    GITHUB_REPOSITORY: 'dueno/repo',
    GITHUB_SHA: SHA_A,
    RUNNER_TEMP: dir,
    GITHUB_OUTPUT: path.join(dir, 'out'),
    GITHUB_STEP_SUMMARY: path.join(dir, 'summary'),
    STUB_LOG: path.join(dir, 'curl.log'),
  };
  if (stub.meta !== undefined) env.STUB_META = stub.meta;
  if (stub.deploy !== undefined) env.STUB_DEPLOY = stub.deploy;
  const r = spawnSync('bash', ['-e', path.join(dir, 'gate.sh')], { env, encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
  const out = fs.readFileSync(env.GITHUB_OUTPUT, 'utf8');
  const calls = fs.existsSync(env.STUB_LOG) ? fs.readFileSync(env.STUB_LOG, 'utf8').trim().split('\n') : [];
  return { run: /^run=(\w+)$/m.exec(out)?.[1], calls, summary: fs.readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8') };
}

const meta = (minutesAgo: number) => JSON.stringify({ generatedAt: iso(minutesAgo) });
const deploys = (sha: string) => JSON.stringify([{ id: 1, sha, environment: 'github-pages' }]);

describe('job gate (puerta de frescura)', () => {
  it('push y ejecución manual compilan siempre, sin consultar nada', () => {
    for (const ev of ['push', 'workflow_dispatch']) {
      const g = runGate(ev, {});
      expect(g.run).toBe('true');
      expect(g.calls).toEqual([]);
    }
  });

  it('programada: web reciente del mismo commit → no compila', () => {
    const g = runGate('schedule', { meta: meta(10), deploy: deploys(SHA_A) });
    expect(g.run).toBe('false');
    expect(g.calls[0]).toMatch(/^https:\/\/dueno\.github\.io\/repo\/data\/meta\.json\?gate=\d+$/);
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

  it('programada: ligeramente en el futuro (< 1 h) se trata como reciente', () => {
    expect(runGate('schedule', { meta: meta(-30), deploy: deploys(SHA_A) }).run).toBe('false');
  });

  it('solo pide permiso de lectura de despliegues', () => {
    const gate = jobBlock('gate');
    expect(gate).toMatch(/permissions:\n\s+deployments: read\n/);
    expect(gate).not.toMatch(/write/);
  });
});

function runTuneDue(log: string | null, force = 'false') {
  const dir = path.join(tmpRoot, `tune-${++seq}`);
  fs.mkdirSync(path.join(dir, 'data-store', 'learning'), { recursive: true });
  if (log !== null) fs.writeFileSync(path.join(dir, 'data-store', 'learning', 'tuning-log.json'), log);
  fs.writeFileSync(path.join(dir, 'tune.sh'), runBlock('tune-due'));
  const env = {
    PATH: process.env.PATH ?? '',
    FUTSTAT_FORCE_TUNE: force,
    GITHUB_OUTPUT: path.join(dir, 'out'),
    GITHUB_STEP_SUMMARY: path.join(dir, 'summary'),
  };
  const r = spawnSync('bash', ['-e', path.join(dir, 'tune.sh')], { env, cwd: dir, encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
  return /^due=(\w+)$/m.exec(fs.readFileSync(env.GITHUB_OUTPUT, 'utf8'))?.[1];
}

describe('prefiltro del autoajuste (paso tune-due)', () => {
  const logAt = (daysAgo: number) => JSON.stringify([{ id: 'r', at: new Date(Date.now() - daysAgo * 86_400_000).toISOString() }]);

  it('usa el mismo periodo que la regla del script', () => {
    expect(RULE.periodDays).toBe(7);
    expect(runTuneDue(logAt(6.9))).toBe('false');
    expect(runTuneDue(logAt(6.6))).toBe('false');
    expect(runTuneDue(logAt(7.01))).toBe('true');
  });

  it('sin rondas, ilegible o forzado → lanza el job', () => {
    expect(runTuneDue(null)).toBe('true');
    expect(runTuneDue('{roto')).toBe('true');
    expect(runTuneDue(logAt(1), 'true')).toBe('true');
    expect(runTuneDue(logAt(1), 'TRUE')).toBe('false');
  });
});

describe('copia semanal y invariantes de seguridad', () => {
  it('copia de los lunes con ventana de 6 h e incluye ledger/ y learning/', () => {
    const weekly = runBlock('weekly');
    expect(weekly).toContain('[ "$(date -u +%u)" = "1" ] && [ "$(date -u +%-H)" -lt 6 ]');
    expect(text).toMatch(/futstat\/data-store\/\*\.json\n\s+futstat\/data-store\/ledger\/\*\*\n\s+futstat\/data-store\/learning\/\*\*/);
  });

  it('todas las actions fijadas a un SHA completo', () => {
    const uses = [...text.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].map((m) => m[1]);
    expect(uses.length).toBeGreaterThan(5);
    for (const u of uses) expect(u).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
  });

  it('ningún bloque run: interpola ${{ }}', () => {
    for (let i = 0; i < lines.length; i++) {
      // Pasos (sangría ≥ 8 o «- run:»); «run:» con sangría 6 es la salida del job gate.
      if (!/^ {8,}run:|^ {6,}- run:/.test(lines[i])) continue;
      const base = indentOf(lines[i]);
      if (lines[i].includes('${{')) throw new Error(`línea ${i + 1}: ${lines[i]}`);
      for (let k = i + 1; k < lines.length && (!lines[k].trim() || indentOf(lines[k]) > base); k++) {
        expect(lines[k], `línea ${k + 1}`).not.toContain('${{');
      }
    }
  });

  it('learn: después del despliegue, solo en main, sin bloquear y con permisos de lectura', () => {
    const learn = jobBlock('learn');
    expect(learn).toMatch(/needs: \[build, deploy\]/);
    expect(learn).toMatch(/if: github\.ref == 'refs\/heads\/main' && needs\.build\.outputs\.tune-due == 'true'/);
    expect(learn).toMatch(/\n {4}continue-on-error: true\n/);
    expect(learn).toMatch(/\n {4}timeout-minutes: \d+\n/);
    expect(learn).toMatch(/permissions:\n\s+contents: read\n/);
    expect(text).toMatch(/^permissions: \{\}$/m);
  });
});
