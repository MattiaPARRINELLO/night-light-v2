/**
 * Reconnaissance de la toile du show lue dans l'iframe (issue #161).
 *
 * La page de setup et la page show sont same-origin, mais vivent dans deux
 * fenêtres distinctes. Chaque fenêtre a son propre constructeur
 * `HTMLCanvasElement` : `node instanceof HTMLCanvasElement` est faux pour une
 * toile d'iframe, même valide. On reconnaît donc la toile par son nom de
 * balise, sans dépendre de la fenêtre qui l'a créée.
 */

export function asShowCanvas(node: Element | null | undefined): HTMLCanvasElement | null {
  if (node === null || node === undefined) return null;
  return node.tagName === "CANVAS" ? (node as HTMLCanvasElement) : null;
}
