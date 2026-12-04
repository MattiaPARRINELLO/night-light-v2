import { App } from "./browser/app";
import { isEmbedded } from "./browser/embed";
import { fetchSettings } from "./core/api";

/**
 * Au tout premier lancement, l'écran de show laisse place à l'assistant.
 *
 * La vérification est bornée dans le temps : un serveur lent ne doit pas
 * empêcher le show de démarrer. En mode intégré (iframe du dashboard), on ne
 * redirige jamais.
 */
async function shouldOpenOnboarding(): Promise<boolean> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 1500);
  try {
    const settings = await fetchSettings(controller.signal);
    return settings.values.onboardingCompleted === false;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timeout);
  }
}

async function boot(): Promise<void> {
  try {
    const embed = isEmbedded(window.location.search);
    if (!embed && (await shouldOpenOnboarding())) {
      window.location.replace("/bienvenue");
      return;
    }
    if (embed) document.documentElement.dataset.embed = "1";
    const app = new App({ embed });
    (window as unknown as { nightLight: App }).nightLight = app;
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
