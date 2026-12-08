/**
 * Focus de la fenêtre, distinct de la visibilité de l'onglet.
 *
 * `document.hidden` ne dit rien d'une fenêtre visible mais inactive : derrière
 * une autre application, elle continuait de rafraîchir à pleine cadence alors
 * que personne ne regardait l'image. Les événements `focus` / `blur` donnent
 * cet état sans interroger le DOM à chaque image.
 */

let focused = true;
let watching = false;

/** Vrai tant que la fenêtre est active. */
export function windowFocused(): boolean {
  return focused;
}

/**
 * Branche les événements une seule fois, en partant de l'état courant.
 *
 * Sans effet hors navigateur, pour que les tests puissent importer les modules
 * voisins sans DOM.
 */
export function watchWindowFocus(): void {
  if (watching) return;
  if (typeof window === "undefined" || typeof document === "undefined") return;
  watching = true;
  focused = document.hasFocus();
  window.addEventListener("focus", () => {
    focused = true;
  });
  window.addEventListener("blur", () => {
    focused = false;
  });
}
