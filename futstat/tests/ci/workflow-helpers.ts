/**
 * Utilidades para probar los workflows de .github/workflows sin GitHub: extraen jobs, pasos, `env:`, `with:` y
 * bloques `run: |` del YAML (formato fijo de estos archivos: jobs con sangría 2, pasos «- » con sangría 6) y los
 * ejecutan con bash y programas falsos (`curl`, `date`, `sleep`, `npx`) en un directorio temporal.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const WORKFLOWS_DIR = path.resolve(__dirname, '../../../.github/workflows');

export interface Workflow {
  file: string;
  text: string;
  lines: string[];
}

export function loadWorkflow(name: string): Workflow {
  const file = path.join(WORKFLOWS_DIR, name);
  const text = fs.readFileSync(file, 'utf8');
  return { file, text, lines: text.split('\n') };
}

export const indentOf = (l: string) => l.length - l.trimStart().length;

/** Líneas de un job (desde «  <job>:» hasta el siguiente job o clave de primer nivel). */
export function jobLines(wf: Workflow, job: string): string[] {
  const i = wf.lines.findIndex((l) => l === `  ${job}:`);
  if (i < 0) throw new Error(`job ${job} no encontrado en ${wf.file}`);
  const out: string[] = [];
  for (let k = i + 1; k < wf.lines.length; k++) {
    if (/^ {0,2}\S/.test(wf.lines[k])) break;
    out.push(wf.lines[k]);
  }
  return out;
}

export const jobBlock = (wf: Workflow, job: string) => jobLines(wf, job).join('\n');

/** Nombres de los jobs del workflow. */
export function jobNames(wf: Workflow): string[] {
  const i = wf.lines.findIndex((l) => l === 'jobs:');
  const out: string[] = [];
  for (let k = i + 1; k < wf.lines.length; k++) {
    const m = /^ {2}([a-z][\w-]*):\s*$/.exec(wf.lines[k]);
    if (m) out.push(m[1]);
  }
  return out;
}

/** Líneas de un paso del job (por su `id:` o por su `name:`). */
export function stepLines(wf: Workflow, job: string, ref: { id?: string; name?: string }): string[] {
  const lines = jobLines(wf, job);
  const hit = lines.findIndex((l) =>
    ref.id !== undefined ? l.trim() === `id: ${ref.id}` && indentOf(l) === 8 : /^ {6}- name: /.test(l) && l.trim().slice('- name: '.length) === ref.name,
  );
  if (hit < 0) throw new Error(`paso ${JSON.stringify(ref)} no encontrado en el job ${job}`);
  let start = hit;
  while (start > 0 && !/^ {6}- /.test(lines[start])) start--;
  const out = [lines[start]];
  for (let k = start + 1; k < lines.length; k++) {
    if (/^ {6}- /.test(lines[k]) || /^ {0,5}\S/.test(lines[k])) break;
    out.push(lines[k]);
  }
  return out;
}

/** Valor de una clave escalar del paso (`if`, `uses`, `timeout-minutes`…). */
export function stepField(step: string[], key: string): string | undefined {
  for (const l of step) {
    const m = new RegExp(`^ {6}(?:- | {2})${key}: (.*)$`).exec(l);
    if (m) return m[1].trim();
  }
  return undefined;
}

/** Bloque YAML anidado (clave con sangría `indent`) como pares clave → valor (sin comillas). */
function mapping(lines: string[], header: RegExp, indent: number): Record<string, string> {
  const i = lines.findIndex((l) => header.test(l));
  const out: Record<string, string> = {};
  if (i < 0) return out;
  let lastKey = '';
  for (let k = i + 1; k < lines.length; k++) {
    const l = lines[k];
    if (!l.trim() || l.trim().startsWith('#')) continue;
    const ind = indentOf(l);
    if (ind < indent) break;
    if (ind > indent) {
      if (lastKey) out[lastKey] = (out[lastKey] ? `${out[lastKey]}\n` : '') + l.trim();
      continue;
    }
    const m = /^([\w-]+):\s?(.*)$/.exec(l.trim());
    if (!m) continue;
    lastKey = m[1];
    let v = m[2].trim();
    if (v === '|') v = '';
    out[m[1]] = v.replace(/^'(.*)'$/, '$1').replace(/^"(.*)"$/, '$1');
  }
  return out;
}

export const stepEnv = (step: string[]) => mapping(step, /^ {8}env:\s*$/, 10);
export const stepWith = (step: string[]) => mapping(step, /^ {8}with:\s*$/, 10);
export const jobOutputs = (wf: Workflow, job: string) => mapping(jobLines(wf, job), /^ {4}outputs:\s*$/, 6);
export const jobPermissions = (wf: Workflow, job: string) => mapping(jobLines(wf, job), /^ {4}permissions:\s*$/, 6);

/** Cuerpo de `run: |` del paso, sin la sangría común. */
export function runOf(step: string[]): string {
  const j = step.findIndex((l) => l.trim() === 'run: |');
  if (j < 0) throw new Error(`el paso no tiene un bloque run: |\n${step.join('\n')}`);
  const base = indentOf(step[j]);
  const body: string[] = [];
  for (let k = j + 1; k < step.length; k++) {
    const l = step[k];
    if (l.trim() && indentOf(l) <= base) break;
    body.push(l.slice(base + 2));
  }
  while (body.length && !body[body.length - 1].trim()) body.pop();
  return body.join('\n');
}

export const runBlock = (wf: Workflow, job: string, id: string) => runOf(stepLines(wf, job, { id }));

/** Variables `env:` del paso con valor fijo (sin expresiones `${{ }}`). */
export function staticEnv(step: string[]): Record<string, string> {
  return Object.fromEntries(Object.entries(stepEnv(step)).filter(([, v]) => !v.includes('${{')));
}

/** Directorio temporal de pruebas (se borra con `cleanup`). */
export function makeTmpRoot(prefix: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  let seq = 0;
  return {
    root,
    next(name: string) {
      const dir = path.join(root, `${name}-${++seq}`);
      fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
      return dir;
    },
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

export function writeExe(file: string, content: string) {
  fs.writeFileSync(file, content, { mode: 0o755 });
}

/**
 * Ruta de la API o de la web que responde el `curl` falso. `match` es una expresión regular sobre la URL;
 * `body` es el contenido (texto u objeto JSON) o `null` para fallar como un 404 (código 22); `seq` da una respuesta
 * distinta en cada llamada (la última se repite); `file` copia un archivo binario; `after` activa la ruta solo
 * después de un POST cuya URL cumpla esa expresión. En los textos, @@NOW@@ es la hora del reloj falso (ISO).
 */
export interface Route {
  match: string;
  method?: 'GET' | 'POST';
  body?: unknown;
  seq?: unknown[];
  file?: string;
  after?: string;
}

/** `curl` falso (Node): registra cada llamada (método, URL y cuerpo) en $STUB_LOG y responde según $STUB_ROUTES. */
export const CURL_STUB = `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
let out = null, url = null, method = 'GET', data = null;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '-o') out = args[++i];
  else if (a === '-X') method = args[++i];
  else if (a === '-d') { data = args[++i]; if (method === 'GET') method = 'POST'; }
  else if (['-H', '--max-time', '--retry', '--retry-delay'].includes(a)) i++;
  else if (a.startsWith('-')) continue;
  else url = a;
}
const log = process.env.STUB_LOG;
const previous = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
fs.appendFileSync(log, JSON.stringify({ method, url, data }) + '\\n');
const routes = JSON.parse(fs.readFileSync(process.env.STUB_ROUTES, 'utf8'));
const stateFile = process.env.STUB_ROUTES + '.state';
const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : {};
const nowIso = () => {
  const c = process.env.FAKE_CLOCK && fs.existsSync(process.env.FAKE_CLOCK) ? Number(fs.readFileSync(process.env.FAKE_CLOCK, 'utf8')) * 1000 : Date.now();
  return new Date(c).toISOString();
};
for (let i = 0; i < routes.length; i++) {
  const r = routes[i];
  if ((r.method || 'GET') !== method) continue;
  if (!new RegExp(r.match).test(url || '')) continue;
  if (r.after && !previous.some((p) => p.method === 'POST' && new RegExp(r.after).test(p.url))) continue;
  let body = r.body;
  if (r.seq) {
    const n = state[i] || 0;
    state[i] = n + 1;
    fs.writeFileSync(stateFile, JSON.stringify(state));
    body = r.seq[Math.min(n, r.seq.length - 1)];
  }
  if (r.file) {
    fs.copyFileSync(r.file, out);
    process.exit(0);
  }
  if (body === null || body === undefined) process.exit(22);
  const text = (typeof body === 'string' ? body : JSON.stringify(body)).split('@@NOW@@').join(nowIso());
  if (out) fs.writeFileSync(out, text);
  else process.stdout.write(text);
  process.exit(0);
}
process.exit(22);
`;

/** `date` falso: la hora sale de $FAKE_CLOCK (segundos Unix); admite -u, -d @N y +FORMATO. */
export const DATE_STUB = `#!/usr/bin/env bash
t="$(cat "$FAKE_CLOCK")"
fmt="+%s"
while [ $# -gt 0 ]; do
  case "$1" in
    -d) t="\${2#@}"; shift 2 ;;
    +*) fmt="$1"; shift ;;
    *) shift ;;
  esac
done
exec ${realBinary('date')} -u -d "@$t" "$fmt"
`;

/** `sleep` falso: no espera; avanza $FAKE_CLOCK y anota los segundos en $SLEEP_LOG. */
export const SLEEP_STUB = `#!/usr/bin/env bash
t="$(cat "$FAKE_CLOCK")"
echo $(( t + \${1%%.*} )) > "$FAKE_CLOCK"
echo "$1" >> "$SLEEP_LOG"
`;

function realBinary(name: string): string {
  for (const dir of ['/usr/bin', '/bin']) {
    if (fs.existsSync(path.join(dir, name))) return path.join(dir, name);
  }
  return name;
}

export interface Call {
  method: string;
  url: string;
  data: string | null;
}

export function readCalls(log: string): Call[] {
  if (!fs.existsSync(log)) return [];
  return fs
    .readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Call);
}

/** Lee las salidas escritas en $GITHUB_OUTPUT (clave=valor). */
export function readOutputs(file: string): Record<string, string> {
  if (!fs.existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /^([\w-]+)=(.*)$/.exec(l);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

export interface ScriptResult {
  status: number | null;
  stdout: string;
  stderr: string;
  outputs: Record<string, string>;
  summary: string;
  calls: Call[];
}

/**
 * Ejecuta un bloque `run:` como lo hace GitHub (`bash -e`) en `dir`, con `curl` falso (rutas `routes`) y las
 * variables indicadas. `bin` puede añadir más programas falsos (nombre → contenido).
 */
export function runScript(
  dir: string,
  script: string,
  opts: { env?: Record<string, string | undefined>; routes?: Route[]; bin?: Record<string, string>; cwd?: string } = {},
): ScriptResult {
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  writeExe(path.join(bin, 'curl'), CURL_STUB);
  for (const [name, content] of Object.entries(opts.bin ?? {})) writeExe(path.join(bin, name), content);
  fs.writeFileSync(path.join(dir, 'routes.json'), JSON.stringify(opts.routes ?? []));
  const file = path.join(dir, `script-${Math.random().toString(36).slice(2)}.sh`);
  fs.writeFileSync(file, script);
  const env: Record<string, string> = {
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    HOME: dir,
    RUNNER_TEMP: dir,
    GITHUB_OUTPUT: path.join(dir, 'out'),
    GITHUB_STEP_SUMMARY: path.join(dir, 'summary'),
    GITHUB_ENV: path.join(dir, 'github-env'),
    GITHUB_API_URL: 'https://api.github.com',
    GITHUB_REPOSITORY: 'dueno/repo',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_REF_NAME: 'main',
    STUB_LOG: path.join(dir, 'curl.log'),
    STUB_ROUTES: path.join(dir, 'routes.json'),
  };
  for (const [k, v] of Object.entries(opts.env ?? {})) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  const r = spawnSync('bash', ['-e', file], { env, cwd: opts.cwd ?? dir, encoding: 'utf8', timeout: 60_000 });
  return {
    status: r.status,
    stdout: r.stdout,
    stderr: r.stderr,
    outputs: readOutputs(env.GITHUB_OUTPUT),
    summary: fs.existsSync(env.GITHUB_STEP_SUMMARY) ? fs.readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8') : '',
    calls: readCalls(env.STUB_LOG),
  };
}
