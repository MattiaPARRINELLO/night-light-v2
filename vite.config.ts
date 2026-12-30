import { defineConfig } from "vite";

const apiTarget = process.env.API_URL ?? "http://127.0.0.1:8787";
// Port réellement écouté par Vite : Portless le fournit dans PORT, sinon
// WEB_PORT / 5173. Il sert à construire le QR vers l'URL LAN joignable.
const webPort = process.env.PORT ?? process.env.WEB_PORT ?? "5173";

const proxy = {
  "/api": {
    target: apiTarget,
    changeOrigin: true,
    headers: { "X-Nightlight-Web-Port": webPort },
    // Derrière le proxy, le serveur doit voir l'adresse réelle du téléphone :
    // sinon tout le réseau paraîtrait local et le ticket comme le canal de
    // contrôle perdraient leur garde-fou.
    xfwd: true,
    // Le canal de contrôle passe par un WebSocket : sans cette option, le proxy
    // HTTP de Vite refuserait la mise à niveau et le téléphone resterait muet.
    ws: true,
  },
  // La page /dmx envoie l'univers sur la même origine que Vite : sans ce
  // proxy, `bun run dev` ne relierait jamais le transport au serveur DMX.
  // `xfwd` transmet l'adresse réelle du client : un téléphone du réseau local
  // ne doit jamais paraître en boucle locale et contourner le jeton opérateur.
  "/ws/dmx": {
    target: apiTarget,
    changeOrigin: true,
    xfwd: true,
    ws: true,
  },
};

export default defineConfig({
  // Chemins relatifs : la même page marche à la racine et sous /nightlight/.
  base: "./",
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: false,
    proxy,
  },
  preview: {
    host: "127.0.0.1",
    port: 4178,
    strictPort: false,
    proxy,
  },
  build: {
    outDir: "dist",
    target: "es2022",
    sourcemap: false,
    assetsDir: "assets",
    // Sept pages : l'écran de show (toile nue), le tableau de bord, le studio
    // d'effets, le setup DMX, la console manuelle, la télécommande mobile et le
    // diagnostic.
    rollupOptions: {
      input: {
        index: "index.html",
        bienvenue: "bienvenue.html",
        dashboard: "dashboard.html",
        effets: "effets.html",
        dmx: "dmx.html",
        "controler-dmx": "controler-dmx.html",
        strobe: "strobe.html",
        "strobe-ensemble": "strobe-ensemble.html",
        remote: "remote.html",
        diagnostic: "diagnostic.html",
      },
    },
  },
});
