/**
 * Hachage déterministe du directeur DMX.
 *
 * Il remplace le hasard quand une variation doit rester reproductible : la même
 * graine, la même scène et le même sel donnent toujours la même valeur, mais
 * deux morceaux ou deux scènes diffèrent.
 */

/** Valeur 0..1, stable pour un triplet d'entiers. */
export function hash01(a: number, b: number, c = 0): number {
  let hash =
    (Math.imul(a | 0, 0x9e3779b1) ^
      Math.imul((b | 0) + 0x632be59b, 0x85ebca77) ^
      Math.imul((c | 0) + 0x1b873593, 0xc2b2ae3d)) >>>
    0;
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x7feb352d);
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 0x846ca68b);
  hash ^= hash >>> 16;
  return (hash >>> 0) / 4294967296;
}
