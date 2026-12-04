/**
 * Hook de frescura del «en vivo» para filas, tarjetas y cabeceras de partido (la regla está en lib/staleness.ts).
 */
import { useMemo } from 'react';
import type { MatchSummary, MetaFile } from '../../types/data';
import { useJson } from './data';
import { FRESH, lastDataAt, liveFreshness, useClock, type LiveFreshness } from './staleness';

type Instant = string | number | Date | null | undefined;

/**
 * Hook: frescura del «en vivo» de un partido (con el marcador en vivo ya aplicado). Solo un partido en vivo lee
 * meta.json y se suscribe al reloj; el resto devuelve FRESH sin coste.
 *  - live: la lectura de ESPN de este partido (su hora cuenta como último dato)
 *  - fallback: generatedAt del archivo que trae el partido, por si meta.json no ha cargado
 */
export function useLiveFreshness(
  match: (Pick<MatchSummary, 'status' | 'date'> & { id?: string; compId?: string }) | null | undefined,
  live?: { updatedAt?: number } | null,
  fallback?: Instant,
): LiveFreshness {
  const isLive = match?.status === 'live';
  const now = useClock(isLive);
  const { data: meta } = useJson<MetaFile>(isLive ? 'meta.json' : null);
  const at = useMemo(
    () => (isLive ? lastDataAt({ live, compId: match?.compId, meta, fallback }) : undefined),
    [isLive, live, match?.compId, meta, fallback],
  );
  if (!isLive) return FRESH;
  return liveFreshness(match, now, at);
}
