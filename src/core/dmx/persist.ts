/**
 * Persistance du setup DMX derrière le stockage local.
 *
 * Le patch et les presets restent lus et écrits dans `localStorage`, pour que la
 * page de setup et le show se répondent sans latence. Un émetteur optionnel
 * recopie chaque écriture vers le serveur : c'est lui qui rend le setup durable,
 * puisque le lanceur ouvre un profil navigateur temporaire sur un port aléatoire.
 * Aucun émetteur installé (tests, page sans serveur) ne change le comportement.
 */

export type DmxPart = "patch" | "presets" | "active";

type DmxPersistSink = (part: DmxPart, value: unknown) => void;

let sink: DmxPersistSink | null = null;

/** Branche l'émetteur des écritures DMX. `null` le débranche. */
export function setDmxPersistSink(next: DmxPersistSink | null): void {
  sink = next;
}

/** Recopie une écriture vers l'émetteur, s'il existe. Jamais d'exception. */
export function persistDmx(part: DmxPart, value: unknown): void {
  if (sink === null) return;
  try {
    sink(part, value);
  } catch {
    // Un émetteur défaillant ne doit jamais casser le setup en cours.
  }
}
