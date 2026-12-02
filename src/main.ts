import { App } from "./browser/app";
import { isEmbedded } from "./browser/embed";

function boot(): void {
  try {
    const embed = isEmbedded(window.location.search);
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
  document.addEventListener("DOMContentLoaded", boot, { once: true });
} else {
  boot();
}
