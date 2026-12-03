/**
 * Valores ACTIVOS de los parámetros ajustables del modelo (campeón del autoajuste semanal, ver params.ts y
 * autotune.ts). El núcleo lee cada parámetro ajustable con `modelParam(id, valorDelCódigo)`: sin sobrescrituras activas
 * devuelve exactamente el valor del código, así que la salida es idéntica byte a byte a la de antes de existir este
 * módulo.
 *
 * Este archivo NO importa nada del núcleo (lo importan ratings, predict, projections, referee, totals, playerFactors…):
 * el registro con las rejillas y la validación está en params.ts. Las sobrescrituras solo se activan al arrancar el
 * build o el banco (`applyParamsFile` de params.ts) o, durante el autoajuste, de forma temporal (`withOverrides`).
 */

let active: Readonly<Record<string, number>> = Object.freeze({});

/** Valor activo del parámetro `id`: la sobrescritura vigente o, si no hay, el valor del código. */
export function modelParam(id: string, codeDefault: number): number {
  const v = active[id];
  return v === undefined ? codeDefault : v;
}

/** Sobrescrituras activas (copia congelada). */
export function activeOverrides(): Readonly<Record<string, number>> {
  return active;
}

/**
 * Sustituye las sobrescrituras activas. NO valida: úsalo solo con valores ya validados por params.ts
 * (`validateOverrides`).
 */
export function setActiveOverrides(o: Readonly<Record<string, number>>): void {
  const out: Record<string, number> = {};
  for (const k of Object.keys(o).sort()) out[k] = o[k];
  active = Object.freeze(out);
}

/** Ejecuta `fn` con otras sobrescrituras activas y restaura las anteriores (también si `fn` lanza). */
export function withOverrides<T>(o: Readonly<Record<string, number>>, fn: () => T): T {
  const prev = active;
  setActiveOverrides(o);
  try {
    return fn();
  } finally {
    active = prev;
  }
}

/** Huella estable de las sobrescrituras activas ('' sin ninguna): forma parte de la clave de caché del banco. */
export function overridesKey(o: Readonly<Record<string, number>> = active): string {
  const keys = Object.keys(o).sort();
  return keys.length ? keys.map((k) => `${k}=${o[k]}`).join(',') : '';
}
