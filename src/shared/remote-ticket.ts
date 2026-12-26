/**
 * Ticket de la télécommande : URL locale et QR, servis par le même serveur.
 *
 * Le ticket opérateur n'est délivré qu'à la boucle locale (dashboard et show).
 * Le ticket invité l'est aussi à l'opérateur authentifié depuis sa télécommande,
 * avec son jeton en en-tête. Un invité n'utilise que le lien du QR.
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

/** Ticket invité ; le jeton opérateur est requis hors boucle locale. */
export async function fetchGuestTicket(token?: string): Promise<RemoteTicket | null> {
  return fetchTicket("/api/remote/guest-ticket", token);
}

/** QR invité chargé avec le jeton : une balise `<img>` n'envoie pas d'en-tête. */
export async function fetchGuestQrUrl(token?: string): Promise<string | null> {
  try {
    const response = await fetch(apiUrl(`/api/remote/guest-qr.svg${portQuery()}`), {
      cache: "no-store",
      headers: authHeaders(token),
    });
    if (!response.ok) return null;
    return URL.createObjectURL(await response.blob());
  } catch {
    return null;
  }
}

function authHeaders(token?: string): Record<string, string> {
  return token === undefined ? {} : { Authorization: `Bearer ${token}` };
}

async function fetchTicket(path: string, token?: string): Promise<RemoteTicket | null> {
  try {
    const response = await fetch(apiUrl(`${path}${portQuery()}`), {
      cache: "no-store",
      headers: authHeaders(token),
    });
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
