/**
 * Budget de performance mesuré, reproductible et publié.
 *
 *   bun run perf:budget
 *   bun run perf:budget -- --update-baseline
 *   bun run perf:budget -- --skip-browser
 *
 * Le harnais lance un serveur réel dans un dossier temporaire (cache et
 * sessions neufs), mesure le démarrage, analyse une piste synthétique de
 * quatre minutes, échantillonne le RSS du serveur et de son worker, puis
 * mesure le rendu du show en 1080p et en 4K dans Chromium.
 *
 * Les mesures sont écrites dans `docs/metrics/performance-latest.json` et
 * comparées à `docs/metrics/performance-baseline.json`. Les verdicts ne
 * dépendent que de seuils explicites (`scripts/perf/budget.ts`).
 */

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { arch, cpus, platform, release, tmpdir, totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";

import {
  evaluateBudgets,
  formatReport,
  hasFailure,
  parsePsTable,
  round,
  stableStringify,
  sumTreeRss,
  type BudgetInput,
  type BudgetResult,
} from "./perf/budget.ts";

const ROOT = resolve(import.meta.dir, "..");
const BASELINE_PATH = join(ROOT, "docs/metrics/performance-baseline.json");
const DEFAULT_OUT = join(ROOT, "docs/metrics/performance-latest.json");
const FIXTURE_SECONDS = 240;
const FIXTURE_NAME = "perf-4min.wav";
const WARMUP_SECONDS = 12;
const ANALYSIS_TIMEOUT_MS = 180_000;

interface Options {
  out: string;
  updateBaseline: boolean;
  reportOnly: boolean;
  skipBrowser: boolean;
  skipAnalysis: boolean;
  skipRender: boolean;
  keep: boolean;
}

interface AnalysisMeasurement {
  durationSec: number;
  wallMs: number;
  serverAnalysisMs: number | null;
  realtimeFactor: number;
  idleRssBytes: number;
  peakRssBytes: number;
  rssGrowthBytes: number;
  samples: number;
  phases: Record<string, number>;
}

interface RenderSample {
  fps: number;
  reportedFps: number;
  quality: number;
  frames: number;
  durationMs: number;
  surface: string;
}

interface RenderMeasurement {
  supported: boolean;
  reason: string | null;
  viewport: string;
  fps: number | null;
  sample: RenderSample | null;
}

interface MachineInfo {
  platform: string;
  release: string;
  arch: string;
  cpuModel: string;
  cpuCount: number;
  memoryTotalBytes: number;
  runtime: string;
  browser: string;
  renderer: string;
}

interface PerfResult {
  schemaVersion: number;
  kind: string;
  generatedAt: string;
  command: string;
  machine: MachineInfo;
  protocol: Record<string, unknown>;
  measurements: {
    startup: {
      serverReadyMs: number | null;
      dashboardBootMs: number | null;
      startupToDashboardMs: number | null;
    };
    analysis: AnalysisMeasurement | null;
    render: {
      fps1080p: RenderMeasurement | null;
      fps4k: RenderMeasurement | null;
    };
  };
  budgets: BudgetResult[];
  limits: string[];
  errors: string[];
}

function parseArgs(argv: string[]): Options {
  const options: Options = {
    out: DEFAULT_OUT,
    updateBaseline: false,
    reportOnly: false,
    skipBrowser: false,
    skipAnalysis: false,
    skipRender: false,
    keep: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--out") {
      const value = argv[index + 1];
      if (value === undefined) throw new Error("--out attend un chemin");
      options.out = resolve(ROOT, value);
      index += 1;
    } else if (arg === "--update-baseline") {
      options.updateBaseline = true;
    } else if (arg === "--report-only") {
      options.reportOnly = true;
    } else if (arg === "--skip-browser") {
      options.skipBrowser = true;
    } else if (arg === "--skip-analysis") {
      options.skipAnalysis = true;
    } else if (arg === "--skip-render") {
      options.skipRender = true;
    } else if (arg === "--keep") {
      options.keep = true;
    } else if (arg === "--help" || arg === "-h") {
      process.stdout.write(
        "Usage : bun scripts/perf-budget.ts [--update-baseline] [--out chemin]\n" +
          "       [--skip-browser] [--skip-analysis] [--skip-render] [--report-only] [--keep]\n",
      );
      process.exit(0);
    } else {
      throw new Error(`option inconnue : ${arg}`);
    }
  }
  return options;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

function resolveVenvExecutable(name: string): string | null {
  const directories = process.platform === "win32" ? ["Scripts", "bin"] : ["bin", "Scripts"];
  const names = process.platform === "win32" ? [`${name}.exe`, name] : [name, `${name}.exe`];
  for (const directory of directories) {
    for (const candidate of names) {
      const path = join(ROOT, ".venv", directory, candidate);
      if (existsSync(path)) return path;
    }
  }
  return null;
}

function pythonCommand(): { command: string; args: string[] } {
  const python = resolveVenvExecutable("python");
  if (python !== null) return { command: python, args: [] };
  return { command: "uv", args: ["run", "python"] };
}

function machineInfo(browser: string): MachineInfo {
  const firstCpu = cpus()[0];
  return {
    platform: platform(),
    release: release(),
    arch: arch(),
    cpuModel: firstCpu?.model ?? "inconnu",
    cpuCount: cpus().length,
    memoryTotalBytes: totalmem(),
    runtime: `Bun ${process.versions.bun ?? "?"} · Node ${process.versions.node ?? "?"}`,
    browser,
    renderer: "inconnu",
  };
}

/** Port libre réservé puis relâché juste avant le lancement du serveur. */
async function findFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}

function makeFixture(path: string, argument: string): void {
  const python = pythonCommand();
  const result = spawnSync(
    python.command,
    [...python.args, "tests/support/make_fixture.py", path, argument],
    { cwd: ROOT, encoding: "utf8", timeout: 120_000 },
  );
  if (result.status !== 0) {
    throw new Error(`génération du fixture impossible : ${result.stderr || result.stdout}`);
  }
}

/** Somme le RSS du serveur et de ses descendants (worker d'analyse inclus). */
function sampleTreeRss(rootPid: number): number {
  if (process.platform === "win32") return 0;
  const result = spawnSync("ps", ["-axo", "pid=,ppid=,rss="], {
    encoding: "utf8",
    timeout: 3_000,
  });
  if (result.status !== 0 || result.stdout === "") return 0;
  return sumTreeRss(parsePsTable(result.stdout), rootPid);
}

function stopServer(child: ChildProcess | null): void {
  if (child === null || child.pid === undefined) return;
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      // Déjà terminé.
    }
  }
}

function writePlayerState(path: string, title: string, durationSec: number): void {
  writeFileSync(
    path,
    JSON.stringify(
      {
        status: "Playing",
        title,
        artist: "",
        album: "",
        length_us: Math.round(durationSec * 1_000_000),
        position: 1.0,
        updated_at: Date.now() / 1000,
        rate: 1.0,
      },
      null,
      2,
    ),
  );
}

interface ServerHandle {
  child: ChildProcess;
  url: string;
  readyMs: number;
  logs: string[];
}

async function startServer(port: number, tempDir: string, playerState: string): Promise<ServerHandle> {
  const python = pythonCommand();
  const playerCommand = [python.command, ...python.args, join(ROOT, "tests/support/fake_playerctl.py")];
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    HOST: "127.0.0.1",
    PORT: String(port),
    CACHE_DIR: join(tempDir, "cache"),
    DATA_DIR: join(tempDir, "data"),
    CONFIG_DIR: join(tempDir, "config"),
    SESSION_DIR: join(tempDir, "night-light-sessions"),
    NIGHTLIGHT_DIST: join(ROOT, "dist"),
    NIGHTLIGHT_OPEN_BROWSER: "0",
    ONBOARDING_COMPLETED: "1",
    NIGHTLIGHT_PLAYERCTL: JSON.stringify(playerCommand),
    FAKE_PLAYER_STATE: playerState,
    WHISPER_ALIGN: "0",
    LOG_LEVEL: "warning",
  };

  const uvicorn = resolveVenvExecutable("uvicorn");
  const command = uvicorn ?? "uv";
  const args = uvicorn !== null
    ? ["server.main:app", "--host", "127.0.0.1", "--port", String(port)]
    : ["run", "uvicorn", "server.main:app", "--host", "127.0.0.1", "--port", String(port)];

  const child = spawn(command, args, {
    cwd: ROOT,
    env,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const logs: string[] = [];
  const remember = (chunk: Buffer): void => {
    for (const line of chunk.toString("utf8").split("\n")) {
      if (line.trim() === "") continue;
      logs.push(line);
      if (logs.length > 40) logs.shift();
    }
  };
  child.stdout?.on("data", remember);
  child.stderr?.on("data", remember);

  const url = `http://127.0.0.1:${port}`;
  const started = performance.now();
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`le serveur est sorti avant /api/health :\n${logs.join("\n")}`);
    }
    try {
      const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1_000) });
      if (response.ok) {
        return { child, url, readyMs: round(performance.now() - started), logs };
      }
    } catch {
      // Pas encore prêt.
    }
    await sleep(25);
  }
  stopServer(child);
  throw new Error(`/api/health n'a pas répondu en 60 s :\n${logs.join("\n")}`);
}

async function uploadFixture(url: string, fixture: string): Promise<Record<string, unknown>> {
  const bytes = readFileSync(fixture);
  const form = new FormData();
  form.append("file", new Blob([bytes], { type: "audio/wav" }), FIXTURE_NAME);
  const response = await fetch(`${url}/api/analyze`, { method: "POST", body: form });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`POST /api/analyze a répondu ${response.status} : ${text.slice(0, 300)}`);
  }
  return JSON.parse(text) as Record<string, unknown>;
}

interface JobPayload {
  jobId: string;
  status: string;
  progress: number;
  phase: string;
  message: string;
  error?: { code?: string; message?: string };
  timings?: {
    analysisMs?: number;
    analysisCache?: boolean;
    localCache?: boolean;
    analysisPhases?: Record<string, number>;
    loadavg?: number[];
  };
}

async function waitForJob(url: string, jobId: string, timeoutMs: number): Promise<{ payload: JobPayload; wallMs: number }> {
  const started = performance.now();
  while (performance.now() - started < timeoutMs) {
    const response = await fetch(`${url}/api/jobs/${jobId}`);
    if (!response.ok) throw new Error(`GET /api/jobs/${jobId} a répondu ${response.status}`);
    const payload = (await response.json()) as JobPayload;
    if (payload.status === "done") return { payload, wallMs: round(performance.now() - started) };
    if (payload.status === "error") {
      throw new Error(
        `analyse en échec (${payload.error?.code ?? "inconnu"}) : ${payload.error?.message ?? "sans message"}`,
      );
    }
    await sleep(100);
  }
  throw new Error(`analyse non terminée après ${Math.round(timeoutMs / 1000)} s`);
}

async function measureAnalysis(
  url: string,
  serverPid: number,
  warmupFixture: string,
  fixture: string,
  durationSec: number,
): Promise<AnalysisMeasurement> {
  // Première passe : chauffe numba et le worker persistant, sans être comptée.
  const warmup = await uploadFixture(url, warmupFixture);
  await waitForJob(url, String(warmup.jobId), ANALYSIS_TIMEOUT_MS);

  const idleRssBytes = sampleTreeRss(serverPid);
  let peakRssBytes = idleRssBytes;
  let samples = 1;
  let sampling = true;
  const sampler = (async () => {
    while (sampling) {
      const value = sampleTreeRss(serverPid);
      if (value > 0) {
        peakRssBytes = Math.max(peakRssBytes, value);
        samples += 1;
      }
      await sleep(100);
    }
  })();

  const started = performance.now();
  let result = await uploadFixture(url, fixture);
  let payload: JobPayload;
  if (result.status === "done") {
    payload = result as unknown as JobPayload;
  } else {
    const job = await waitForJob(url, String(result.jobId), ANALYSIS_TIMEOUT_MS);
    payload = job.payload;
  }
  const wallMs = round(performance.now() - started);
  sampling = false;
  await sampler;
  peakRssBytes = Math.max(peakRssBytes, sampleTreeRss(serverPid));

  if (payload.timings?.analysisCache === true || payload.timings?.localCache === true) {
    throw new Error("l'analyse mesurée a touché un cache : le protocole exige un chemin froid");
  }

  const phases = payload.timings?.analysisPhases ?? {};
  return {
    durationSec,
    wallMs,
    serverAnalysisMs: payload.timings?.analysisMs ?? null,
    realtimeFactor: round(durationSec / (wallMs / 1000)),
    idleRssBytes,
    peakRssBytes,
    rssGrowthBytes: Math.max(0, peakRssBytes - idleRssBytes),
    samples,
    phases,
  };
}

async function loadChromium(): Promise<{
  chromium: { launch: (options: Record<string, unknown>) => Promise<unknown> };
} | null> {
  try {
    return (await import("playwright")) as unknown as {
      chromium: { launch: (options: Record<string, unknown>) => Promise<unknown> };
    };
  } catch {
    return null;
  }
}

interface BrowserPage {
  goto: (url: string, options?: Record<string, unknown>) => Promise<unknown>;
  waitForFunction: (fn: string, arg?: unknown, options?: Record<string, unknown>) => Promise<unknown>;
  evaluate: <T>(fn: () => T) => Promise<T>;
  setViewportSize: (size: { width: number; height: number }) => Promise<void>;
  setInputFiles: (selector: string, files: string) => Promise<void>;
  close: () => Promise<void>;
}

interface BrowserContext {
  newPage: () => Promise<BrowserPage>;
  close: () => Promise<void>;
}

interface Browser {
  version: () => string;
  newContext: (options: Record<string, unknown>) => Promise<BrowserContext>;
  close: () => Promise<void>;
}

const DASHBOARD_READY = `(() => {
  const note = document.getElementById("limits-note");
  return note !== null && (note.textContent ?? "").startsWith("Limites");
})()`;

async function readRenderState(
  dashboardPage: BrowserPage,
  showPage: BrowserPage,
): Promise<{ frame: number; fps: number; quality: number; surface: string }> {
  const state = await dashboardPage.evaluate(() => {
    const text = (id: string): string => document.getElementById(id)?.textContent ?? "";
    return {
      frame: Number(text("render-show-frame")),
      fps: Number(text("render-show-fps")),
      quality: Number(text("render-show-q")),
    };
  });
  const surface = await showPage.evaluate(() => {
    const canvas = document.getElementById("stage");
    return canvas instanceof HTMLCanvasElement ? `${canvas.width}x${canvas.height}` : "inconnue";
  });
  return { ...state, surface };
}

async function sampleRender(
  dashboardPage: BrowserPage,
  showPage: BrowserPage,
  durationMs: number,
): Promise<RenderSample> {
  const before = await readRenderState(dashboardPage, showPage);
  const started = Date.now();
  await sleep(durationMs);
  const after = await readRenderState(dashboardPage, showPage);
  const elapsed = Date.now() - started;
  const frames = after.frame - before.frame;
  const fps = Number.isFinite(frames) && frames >= 0 ? (frames * 1000) / elapsed : after.fps;
  return {
    fps: round(fps, 1),
    reportedFps: round(after.fps, 1),
    quality: round(after.quality, 2),
    frames,
    durationMs: elapsed,
    surface: after.surface,
  };
}

async function measureRender(
  context: BrowserContext,
  dashboardPage: BrowserPage,
  baseUrl: string,
  fixture: string,
  durationSec: number,
  title: string,
  playerState: string,
): Promise<{ fps1080p: RenderMeasurement; fps4k: RenderMeasurement }> {
  const show = await context.newPage();
  await show.setViewportSize({ width: 1920, height: 1080 });
  await show.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });
  writePlayerState(playerState, title, durationSec);

  await dashboardPage.waitForFunction(DASHBOARD_READY, undefined, { timeout: 30_000 });
  await show.setInputFiles("#file-input", fixture);
  await show.waitForFunction(
    `document.body.dataset.analysisReady === "true"`,
    undefined,
    { timeout: 120_000 },
  );
  await show.waitForFunction(
    `(() => { const screen = document.getElementById("screen-show"); return screen !== null && !screen.hidden; })()`,
    undefined,
    { timeout: 60_000 },
  );
  await dashboardPage.waitForFunction(
    `(() => { const node = document.getElementById("render-show-frame"); return node !== null && node.textContent !== "—"; })()`,
    undefined,
    { timeout: 30_000 },
  );

  await sleep(2_500);
  const sample1080 = await sampleRender(dashboardPage, show, 6_000);
  const fps1080p: RenderMeasurement = {
    supported: true,
    reason: null,
    viewport: "1920x1080",
    fps: sample1080.fps,
    sample: sample1080,
  };

  let fps4k: RenderMeasurement = {
    supported: false,
    reason: "mesure 4K non exécutée",
    viewport: "3840x2160",
    fps: null,
    sample: null,
  };
  try {
    await show.setViewportSize({ width: 3840, height: 2160 });
    await sleep(4_000);
    const sample4k = await sampleRender(dashboardPage, show, 6_000);
    const valid = Number.isFinite(sample4k.fps) && sample4k.fps > 0;
    fps4k = {
      supported: valid,
      reason: valid ? null : "aucune image mesurée en 4K",
      viewport: "3840x2160",
      fps: valid ? sample4k.fps : null,
      sample: valid ? sample4k : null,
    };
  } catch (error) {
    fps4k = {
      supported: false,
      reason: error instanceof Error ? error.message : String(error),
      viewport: "3840x2160",
      fps: null,
      sample: null,
    };
  }

  await show.close();
  return { fps1080p, fps4k };
}

function readBaselineMeasurements(path: string): Record<string, number> | null {
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as {
      measurements?: Record<string, unknown>;
    };
    const measurements = parsed.measurements;
    if (measurements === undefined) return null;
    const flat: Record<string, number> = {};
    const startup = measurements.startup as Record<string, number> | undefined;
    const analysis = measurements.analysis as Record<string, number> | undefined;
    const render = measurements.render as Record<string, unknown> | undefined;
    if (startup?.startupToDashboardMs !== undefined) {
      flat["startup.dashboard"] = startup.startupToDashboardMs;
    }
    if (analysis?.wallMs !== undefined) flat["analysis.4min"] = analysis.wallMs;
    if (analysis?.idleRssBytes !== undefined) flat["memory.idle"] = analysis.idleRssBytes;
    if (analysis?.peakRssBytes !== undefined) flat["memory.peak"] = analysis.peakRssBytes;
    const fps1080 = render?.fps1080p as { fps?: number } | null | undefined;
    if (fps1080?.fps !== undefined && fps1080.fps !== null) flat["render.1080p"] = fps1080.fps;
    const fps4k = render?.fps4k as { fps?: number } | null | undefined;
    if (fps4k?.fps !== undefined && fps4k.fps !== null) flat["render.4k"] = fps4k.fps;
    return flat;
  } catch {
    return null;
  }
}

function printBaselineDeltas(results: BudgetResult[], baseline: Record<string, number> | null): void {
  if (baseline === null) return;
  const lines: string[] = [];
  for (const result of results) {
    const previous = baseline[result.id];
    if (previous === undefined || result.measured === null) continue;
    const delta = result.measured - previous;
    const percent = previous === 0 ? 0 : (delta / previous) * 100;
    const sign = delta > 0 ? "+" : "";
    lines.push(
      `  ${result.label} : ${sign}${round(delta)} (${sign}${round(percent, 1)} %) vs baseline`,
    );
  }
  if (lines.length > 0) {
    process.stdout.write("\nÉcart avec docs/metrics/performance-baseline.json\n");
    process.stdout.write(`${lines.join("\n")}\n`);
  }
}

function buildLimits(options: Options, browser: string, render4k: RenderMeasurement | null): string[] {
  const limits: string[] = [];
  if (browser === "absent" || options.skipBrowser) {
    limits.push("Navigateur indisponible : démarrage jusqu'au dashboard et rendu non mesurés.");
  }
  limits.push(
    "Le rendu dépend du backend graphique de Chromium (`machine.renderer`) : SwiftShader sans GPU, pilote matériel sinon.",
  );
  limits.push(
    "Le morceau d'analyse est synthétique (quatre minutes, tempo et sections connus), pas un fichier Deezer réel.",
  );
  limits.push(
    "Le RSS est échantillonné à 100 ms dans l'arbre du serveur : un pic plus court peut être manqué.",
  );
  if (render4k !== null && !render4k.supported) {
    limits.push(`Mesure 4K indisponible : ${render4k.reason ?? "raison inconnue"}.`);
  }
  limits.push(
    "Sur les runners GitHub partagés, seul le rapport est publié : les seuils n'y servent pas de porte bloquante.",
  );
  return limits;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const tempDir = mkdtempSync(join(tmpdir(), "night-light-perf-"));
  const playerState = join(tempDir, "player-state.json");
  let server: ServerHandle | null = null;
  let browser: Browser | null = null;
  let context: BrowserContext | null = null;
  const errors: string[] = [];
  let browserLabel = "absent";

  const result: PerfResult = {
    schemaVersion: 1,
    kind: "night-light-performance-budget",
    generatedAt: new Date().toISOString(),
    command: "bun run perf:budget",
    machine: machineInfo(browserLabel),
    protocol: {
      fixture: `piste synthétique de ${FIXTURE_SECONDS} s (tests/support/make_fixture.py rich:${FIXTURE_SECONDS})`,
      warmup: `piste de ${WARMUP_SECONDS} s analysée avant la mesure pour chauffer numba`,
      cache: "CACHE_DIR, DATA_DIR, CONFIG_DIR et SESSION_DIR dans un dossier temporaire neuf",
      whisper: "alignement Whisper désactivé (WHISPER_ALIGN=0)",
      startupThreshold: "serveur lancé puis dashboard.html utilisable, navigateur déjà ouvert",
      render: "show synchronisé sur un faux lecteur, compteur d'images du dashboard",
      renderSampleMs: 6_000,
      renderSurface:
        "la surface interne est plafonnée par renderPixelRatio ; `surface` donne les pixels réellement dessinés",
    },
    measurements: {
      startup: { serverReadyMs: null, dashboardBootMs: null, startupToDashboardMs: null },
      analysis: null,
      render: { fps1080p: null, fps4k: null },
    },
    budgets: [],
    limits: [],
    errors,
  };

  try {
    if (!existsSync(join(ROOT, "dist/index.html"))) {
      throw new Error("dist/ absent : lance `bun run build` avant la mesure");
    }

    let chromium: Awaited<ReturnType<typeof loadChromium>> = null;
    if (!options.skipBrowser) {
      chromium = await loadChromium();
      if (chromium === null) {
        errors.push("Playwright introuvable : mesures navigateur ignorées.");
      } else {
        browser = (await chromium.chromium.launch({
          headless: true,
          args: [
            "--autoplay-policy=no-user-gesture-required",
            "--disable-background-timer-throttling",
            "--disable-backgrounding-occluded-windows",
            "--disable-renderer-backgrounding",
            // Sans ces trois options, Chromium headless retombe sur SwiftShader
            // et le budget 1080p mesure un rendu logiciel, pas la machine.
            "--enable-gpu",
            "--use-gl=angle",
            "--use-angle=gl",
          ],
        })) as Browser;
        browserLabel = `Chromium ${browser.version()}`;
      }
    } else {
      browserLabel = "absent (--skip-browser)";
    }

    const fixture = join(tempDir, FIXTURE_NAME);
    const warmupFixture = join(tempDir, "perf-warmup.wav");
    if (!options.skipAnalysis || !options.skipRender) {
      makeFixture(fixture, `rich:${FIXTURE_SECONDS}`);
    }
    if (!options.skipAnalysis) {
      makeFixture(warmupFixture, `rich:${WARMUP_SECONDS}`);
    }

    writePlayerState(playerState, "perf-4min", FIXTURE_SECONDS);
    const port = await findFreePort();
    const spawnStarted = performance.now();
    server = await startServer(port, tempDir, playerState);
    result.measurements.startup.serverReadyMs = server.readyMs;
    let idleRss = 0;

    if (browser !== null && !options.skipBrowser) {
      context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const dashboard = await context.newPage();
      const navigationStarted = performance.now();
      await dashboard.goto(`${server.url}/dashboard.html`, { waitUntil: "domcontentloaded" });
      await dashboard.waitForFunction(DASHBOARD_READY, undefined, { timeout: 30_000 });
      result.measurements.startup.dashboardBootMs = round(performance.now() - navigationStarted);
      result.measurements.startup.startupToDashboardMs = round(performance.now() - spawnStarted);
      result.machine.renderer = await dashboard.evaluate(() => {
        const canvas = document.createElement("canvas");
        const gl = canvas.getContext("webgl");
        if (gl === null) return "Canvas 2D sans WebGL";
        const debug = gl.getExtension("WEBGL_debug_renderer_info");
        return debug === null
          ? String(gl.getParameter(gl.RENDERER))
          : String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL));
      });

      // Le préchauffage numba lancé par le lifespan continue en tâche de fond :
      // on le laisse finir avant de lire le RSS au repos et de mesurer l'analyse.
      await sleep(3_000);
      idleRss = sampleTreeRss(server.child.pid ?? 0);

      if (!options.skipAnalysis) {
        result.measurements.analysis = await measureAnalysis(
          server.url,
          server.child.pid ?? 0,
          warmupFixture,
          fixture,
          FIXTURE_SECONDS,
        );
      }

      if (!options.skipRender) {
        try {
          const render = await measureRender(
            context,
            dashboard,
            server.url,
            fixture,
            FIXTURE_SECONDS,
            "perf-4min",
            playerState,
          );
          result.measurements.render = render;
        } catch (error) {
          errors.push(
            `mesure du rendu impossible : ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      await dashboard.close();
    } else if (!options.skipAnalysis) {
      await sleep(3_000);
      idleRss = sampleTreeRss(server.child.pid ?? 0);
      result.measurements.analysis = await measureAnalysis(
        server.url,
        server.child.pid ?? 0,
        warmupFixture,
        fixture,
        FIXTURE_SECONDS,
      );
    }

    if (result.measurements.analysis !== null && result.measurements.analysis.idleRssBytes === 0 && idleRss > 0) {
      result.measurements.analysis.idleRssBytes = idleRss;
    }

    const render4k = result.measurements.render.fps4k;
    result.machine = { ...machineInfo(browserLabel), renderer: result.machine.renderer };
    result.limits = buildLimits(options, browserLabel, render4k);

    const budgetInput: BudgetInput = {
      startupToDashboardMs: result.measurements.startup.startupToDashboardMs,
      analysisWallMs: result.measurements.analysis?.wallMs ?? null,
      idleRssBytes: result.measurements.analysis?.idleRssBytes ?? idleRss ?? null,
      peakRssBytes: result.measurements.analysis?.peakRssBytes ?? null,
      fps1080p: result.measurements.render.fps1080p?.fps ?? null,
      fps4k: render4k?.fps ?? null,
      render4kSupported: render4k?.supported ?? false,
    };
    result.budgets = evaluateBudgets(budgetInput);

    mkdirSync(dirname(options.out), { recursive: true });
    const previousBaseline = readBaselineMeasurements(BASELINE_PATH);
    writeFileSync(options.out, stableStringify(result));
    if (options.updateBaseline) {
      writeFileSync(BASELINE_PATH, stableStringify(result));
    }

    process.stdout.write(formatReport(result.budgets));
    printBaselineDeltas(result.budgets, previousBaseline);
    process.stdout.write(`Résultat : ${options.out}\n`);
    if (options.updateBaseline) {
      process.stdout.write(`Baseline mise à jour : ${BASELINE_PATH}\n`);
    }
    for (const error of errors) process.stderr.write(`Attention : ${error}\n`);

    if (hasFailure(result.budgets) && !options.reportOnly) {
      process.exitCode = 1;
    }
  } finally {
    if (context !== null) await context.close().catch(() => {});
    if (browser !== null) await browser.close().catch(() => {});
    stopServer(server?.child ?? null);
    if (options.keep) {
      process.stdout.write(`Dossier temporaire conservé : ${tempDir}\n`);
    } else {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

await main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exit(1);
});
