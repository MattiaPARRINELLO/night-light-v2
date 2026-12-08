/**
 * Affiche le QR de la télécommande sur l'écran de show.
 *
 * Le serveur ne délivre le ticket qu'à la boucle locale et seulement si une
 * adresse LAN joignable existe : sans réseau, la carte reste masquée. Le QR
 * disparaît en mode kiosque (le dashboard reprend la main).
 */

import { displayRemoteUrl, fetchRemoteTicket, remoteQrSrc } from "../shared/remote-ticket";

/** Rafraîchit assez souvent pour suivre un changement de réseau, sans coût. */
const REFRESH_MS = 30_000;

async function refresh(
  card: HTMLElement,
  image: HTMLImageElement,
  label: HTMLElement,
): Promise<void> {
  const ticket = await fetchRemoteTicket();
  if (ticket === null || !ticket.available || ticket.url === null) {
    card.hidden = true;
    return;
  }
  image.src = remoteQrSrc();
  // Le fragment porte le jeton : on ne l'écrit jamais à l'écran.
  label.textContent = displayRemoteUrl(ticket.url);
  card.hidden = false;
}

export function mountRemoteTicket(): void {
  const card = document.getElementById("show-remote-link");
  const image = document.getElementById("show-remote-qr");
  const label = document.getElementById("show-remote-url");
  if (!(image instanceof HTMLImageElement) || card === null || label === null) return;

  const reload = (): void => void refresh(card, image, label);
  reload();
  window.setInterval(() => {
    if (!document.hidden) reload();
  }, REFRESH_MS);
}
