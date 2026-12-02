/**
 * Attente entre deux morceaux, quand la piste suivante est déjà en cache.
 *
 * La file d'attente Deezer n'est pas lisible : la piste suivante n'est connue
 * qu'au moment où le lecteur la démarre. À la fin d'un morceau, on garde donc la
 * dernière image quelques instants pour laisser au lecteur le temps de
 * l'annoncer. Si elle est déjà sur disque, on prolonge cette attente le temps de
 * charger son analyse, au lieu de montrer l'écran de dépôt et le direct.
 *
 * Le comportement reste une fonction du temps : aucun état accumulé hors de
 * l'attente elle-même.
 */

import { shouldAutoResolve } from "./nowPlaying";
import type { NowPlayingResponse } from "./api";

/** Durée maximale pendant laquelle on attend l'annonce de la piste suivante. */
export const END_OF_TRACK_DISCOVERY_MS = 1200;

/** Plafond de l'attente d'une piste en cache, pour ne jamais figer l'image. */
export const CACHED_CHAIN_TIMEOUT_MS = 3000;

export interface TrackGap {
  /** Instant (epoch ms) au-delà duquel on renonce et on repasse au direct. */
  untilMs: number;
  /** Morceau suivant attendu, ou vide tant que le lecteur ne l'a pas annoncé. */
  key: string;
}

/** Ouvre l'attente de fin de morceau. */
export function startTrackGap(nowMs: number): TrackGap {
  return { untilMs: nowMs + END_OF_TRACK_DISCOVERY_MS, key: "" };
}

/**
 * Le lecteur a annoncé une piste déjà en cache : on prolonge l'attente jusqu'à
 * la fin de sa résolution.
 */
export function holdForCachedTrack(nowMs: number, key: string): TrackGap {
  return { untilMs: nowMs + CACHED_CHAIN_TIMEOUT_MS, key };
}

/** L'attente a-t-elle dépassé son échéance ? */
export function trackGapExpired(gap: TrackGap | null, nowMs: number): boolean {
  return gap !== null && nowMs >= gap.untilMs;
}

/**
 * La piste annoncée peut-elle enchaîner sans passer par le direct ?
 *
 * Il faut qu'elle soit réellement en lecture, non ambiguë, et que son audio
 * comme son analyse soient déjà sur disque : c'est la seule situation où le
 * chargement est assez court pour ne pas montrer l'écran d'attente.
 */
export function canChainFromCache(data: NowPlayingResponse | null): boolean {
  if (!shouldAutoResolve(data) || data === null) return false;
  return data.audioCached === true && data.analysisCached === true;
}
