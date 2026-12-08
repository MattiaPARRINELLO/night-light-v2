/**
 * Ticket de la télécommande : URL locale et QR, servis par le même serveur.
 *
 * Le ticket n'est délivré qu'à la boucle locale (dashboard et show). Depuis un
 * téléphone, on ne demande jamais ce ticket : on utilise le lien du QR.
 */

interface TicketResponse {
  available?: unknown;
  url?: unknown;
}

export interface RemoteTicket {
  available: boolean;
  url: string | null;
}

/** Port de la page, pour que le lien scanné atteigne la même origine. */
function portQuery(): string {
  return location.port === "" ? "" : `?port=${encodeURIComponent(location.port)}`;
}

/** Adresse de l'image QR, utile seulement quand un ticket est disponible. */
export function remoteQrSrc(): string {
  return `/api/remote/qr.svg${portQuery()}`;
}

/** Demande le ticket courant, sans jamais jeter d'exception à l'appelant. */
export async function fetchRemoteTicket(): Promise<RemoteTicket | null> {
  try {
    const response = await fetch(`/api/remote/ticket${portQuery()}`, { cache: "no-store" });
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
