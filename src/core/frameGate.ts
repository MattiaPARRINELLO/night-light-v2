/**
 * Décision de rendu partagée par les boucles d'animation.
 *
 * `requestAnimationFrame` continue de tourner à 60 img/s même quand la fenêtre
 * est visible mais inactive : le spectacle, l'ambiance du direct, l'aperçu des
 * effets et le tracé du tableau de bord repeignaient donc pour personne, pour
 * environ 0,85 cœur mesuré. Une fenêtre sans focus se contente d'une image sur
 * deux ; un show calé sur un lecteur externe, lui, garde sa cadence.
 *
 * Rien n'est accumulé ici : le temps du spectacle vient toujours de
 * `audio.currentTime` ou de `performance.now()`. Sauter une image ne décale
 * donc pas la suite, et il n'y a pas de saut visuel à rattraper au retour du
 * focus.
 */

/**
 * Période minimale entre deux images quand la fenêtre n'a pas le focus.
 *
 * Deux images de 60 Hz sont espacées de 33,3 ms ; 32 ms laisse passer une image
 * sur deux malgré la gigue des horodatages, et ramène aussi les écrans à
 * 120 Hz autour de 30 img/s.
 */
export const UNFOCUSED_FRAME_MS = 32;

/**
 * Période minimale d'une boucle.
 *
 * La cadence de base (une ambiance déjà bridée, par exemple) reste appliquée
 * quand la fenêtre a le focus ; sinon la plus lente des deux l'emporte.
 */
export function renderIntervalMs(focused: boolean, baseMs = 0): number {
  return focused ? baseMs : Math.max(baseMs, UNFOCUSED_FRAME_MS);
}

/**
 * Vrai quand `timestamp` doit donner une nouvelle image.
 *
 * `lastRenderAt` à zéro laisse toujours passer la première image, pour ne pas
 * retarder l'ouverture. Un intervalle nul ou invalide rend chaque image.
 */
export function shouldRenderFrame(
  timestamp: number,
  lastRenderAt: number,
  intervalMs: number,
): boolean {
  if (!Number.isFinite(timestamp)) return true;
  if (lastRenderAt <= 0) return true;
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) return true;
  return timestamp - lastRenderAt >= intervalMs;
}
