/**
 * Algunos tests (tests/app/robustness.test.ts) usan los datos de prueba de public/mock-data, que no se versionan
 * (.gitignore). Si no existen —por ejemplo en GitHub Actions— se generan una vez antes de los tests.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** learning.json con el contrato actual (live.voided y updates.recordedSince obligatorios): uno anterior se regenera. */
function learningIsCurrent(file: string): boolean {
  try {
    const f = JSON.parse(fs.readFileSync(file, 'utf8')) as { live?: { voided?: unknown }; updates?: { recordedSince?: unknown } };
    return typeof f?.live?.voided === 'number' && typeof f?.updates?.recordedSince === 'string';
  } catch {
    return false;
  }
}

/** model.json con el contrato actual (backtest con mercado ⇒ modelOnMarket, la comparación pareada): uno anterior se regenera. */
function modelIsCurrent(file: string): boolean {
  try {
    const bt = (JSON.parse(fs.readFileSync(file, 'utf8')) as { backtest?: { market?: unknown; modelOnMarket?: unknown } }).backtest;
    return !!bt && (!bt.market || typeof bt.modelOnMarket === 'object');
  } catch {
    return false;
  }
}

export default async function setup(): Promise<void> {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  // confidence.json: datos de prueba generados antes de los pronósticos de alta confianza → se regeneran
  const dir = path.join(root, 'public', 'mock-data');
  if (
    fs.existsSync(path.join(dir, 'meta.json')) &&
    fs.existsSync(path.join(dir, 'confidence.json')) &&
    fs.existsSync(path.join(dir, 'combo6.json')) &&
    learningIsCurrent(path.join(dir, 'learning.json')) &&
    modelIsCurrent(path.join(dir, 'model.json'))
  ) {
    return;
  }
  await import('../../scripts/mock-data'); // el script genera los archivos al importarse
}
