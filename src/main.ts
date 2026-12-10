import { App } from "./browser/app";
import { isEmbedded } from "./browser/embed";
import { mountRemoteTicket } from "./browser/remote-ticket";
import { fetchSettings } from "./core/api";
import { hydrateDmxState, installDmxPersistence } from "./shared/dmxState";

/**
 * Préférences nécessaires avant le premier rendu.
 *
 * La vérification est bornée dans le temps : un serveur lent ne doit pas
 * empêcher le show de démarrer. En mode intégré (iframe du dashboard), on ne
 * redirige jamais, mais la réduction des flashs s'applique quand même.
 */
interface StartupPreferences {
  onboardingCompleted: boolean;
  reduceFlashes: boolean;
}

async function loadStartupPreferences(): Promise<StartupPreferences | null> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 1500);
  try {
    const settings = await fetchSettings(controller.signal);
    return {
      onboardingCompleted: settings.values.onboardingCompleted === true,
      reduceFlashes: settings.values.reduceFlashes === true,
    };
  } catch {
    return null;
  } finally {
    window.clearTimeout(timeout);
  }
}

async function boot(): Promise<void> {
  try {
    const embed = isEmbedded(window.location.search);
    const preferences = await loadStartupPreferences();
    if (!embed && preferences?.onboardingCompleted === false) {
      window.location.replace("/bienvenue");
      return;
    }
    // Le setup DMX précède la construction de l'application : `AppDmx` lit le
    // patch à son démarrage, et le navigateur du lanceur a un profil neuf. Il
    // n'est hydraté qu'une fois le premier lancement écarté.
    installDmxPersistence();
    await hydrateDmxState();
    if (embed) document.documentElement.dataset.embed = "1";
    const app = new App({ embed, reduceFlashes: preferences?.reduceFlashes === true });
    (window as unknown as { nightLight: App }).nightLight = app;
    mountRemoteTicket();
    mountRemoteTicket();
  } catch (error) {
    console.error("Impossible de démarrer Night Light", error);
    const live = document.getElementById("live");
    if (live !== null) {
      live.textContent =
        "Impossible de démarrer l'application dans ce navigateur. Essaie une version récente de Chrome, Edge, Firefox ou Safari.";
    }
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => void boot(), { once: true });
} else {
  void boot();
}
