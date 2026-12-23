/**
 * Ticket de la télécommande : URL locale et QR, servis par le même serveur.
 *
 * Le ticket n'est délivré qu'à la boucle locale (dashboard et show). Depuis un
 * téléphone, on ne demande jamais ce ticket : on utilise le lien du QR.
 */

import { apiUrl } from "./apiBase";

interface TicketResponse {
  available?: unknown;
  url?: unknown;
}

export interface RemoteTicket {
  available: boolean;
  url: string | null;
}

/** QR du lien invité : file et ajout seulement, jamais les réglages show. */
export function remoteQrSrc(): string {
  return apiUrl(`/api/remote/guest-qr.svg${portQuery()}`);
}

/** Port de la page, pour que le lien scanné atteigne la même origine. */
function portQuery(): string {
  return location.port === "" ? "" : `?port=${encodeURIComponent(location.port)}`;
}

/** Adresse de l'image QR, utile seulement quand un ticket est disponible. */
/** Demande le ticket courant, sans jamais jeter d'exception à l'appelant. */
export async function fetchRemoteTicket(): Promise<RemoteTicket | null> {
  return fetchTicket("/api/remote/ticket");
}

/** QR du lien invité : file et ajout seulement, jamais les réglages show. */
export function guestQrSrc(): string {
  return apiUrl(`/api/remote/guest-qr.svg${portQuery()}`);
}

export async function fetchGuestTicket(): Promise<RemoteTicket | null> {
  return fetchTicket("/api/remote/guest-ticket");
}

async function fetchTicket(path: string): Promise<RemoteTicket | null> {
  try {
    const response = await fetch(apiUrl(`${path}${portQuery()}`), { cache: "no-store" });
    if (!response.ok) return null;
    const payload = (await response.json()) as TicketResponse;
    if (payload.available !== true || typeof payload.url !== "string") {
      return { available: false, url: null };
    }
    return { available: true, url: payload.url };
  } catch {
    return null;
  }
}

/** Masque le fragment du lien : le jeton ne doit pas traîner à l'écran. */
export function displayRemoteUrl(url: string): string {
  const cut = url.indexOf("#");
  return cut === -1 ? url : `${url.slice(0, cut)}#…`;
}
