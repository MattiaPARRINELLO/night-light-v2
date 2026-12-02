/**
 * Mode intégration du show.
 *
 * La page de setup DMX affiche le show dans une iframe pour juger la lumière
 * et la vidéo ensemble. Cette copie jouerait sa propre bande son en plus de la
 * musique de la salle : `?embed=1` déclare l'intégration et coupe le son.
 *
 * Le marqueur est un paramètre d'URL explicite, pas une détection du contexte :
 * une page ouverte dans un cadre pour une autre raison garde son comportement
 * normal, et la page show seule n'est jamais modifiée.
 */
export function isEmbedded(search: string): boolean {
  return new URLSearchParams(search).get("embed") === "1";
}
