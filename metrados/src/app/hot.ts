/**
 * Conservar el proyecto cuando la página publicada se recarga sola.
 *
 * Vista como página de Claude, publicar una versión nueva recarga la app a quien la tenga abierta. El guardado
 * local (IndexedDB) ya cubre ese caso, pero puede no estar disponible dentro de la página; la plataforma ofrece
 * además `claude.hot`: se le entrega el estado justo antes de recargar y lo devuelve al arrancar. Los archivos de
 * los planos no viajan ahí (son binarios grandes): si faltan, la pestaña Láminas ofrece volver a cargarlos.
 */
import { sanitizeProject, type Project } from '../core/model';

interface Hot {
  snapshot?: (fn: () => unknown) => void;
  ready?: (fn: (data: unknown) => void) => void;
  data?: unknown;
}

const hot = (): Hot | undefined => (typeof window === 'undefined' ? undefined : (window as unknown as { claude?: { hot?: Hot } }).claude?.hot);

/** El proyecto que la plataforma guardó antes de recargar la página, si lo hay y es válido. */
export function hotProject(): Promise<Project | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (data: unknown): void => {
      if (done) return;
      done = true;
      const raw = data && typeof data === 'object' ? (data as { project?: unknown }).project : undefined;
      resolve(raw ? sanitizeProject(raw) : null);
    };
    const h = hot();
    if (!h) return finish(null);
    try {
      if (typeof h.ready === 'function') {
        h.ready(finish);
        // Si la plataforma no llega a contestar, se arranca con lo que haya.
        setTimeout(() => finish(h.data ?? null), 1500);
      } else finish(h.data ?? null);
    } catch {
      finish(null);
    }
  });
}

/** Deja a la plataforma la forma de pedir el proyecto actual (el de demostración intacto no hace falta guardarlo). */
export function keepHotSnapshot(current: () => Project): void {
  try {
    hot()?.snapshot?.(() => {
      const p = current();
      return p.sample || (p.sheets.length === 0 && p.partidas.length === 0) ? {} : { project: p };
    });
  } catch {
    /* la plataforma no ofrece esa función: queda el guardado local */
  }
}
