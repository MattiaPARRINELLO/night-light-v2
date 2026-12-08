/**
 * Calculs purs du budget de performance.
 *
 * Le harnais (`scripts/perf-budget.ts`) collecte des mesures ; ce module les
 * transforme en verdicts reproductibles. Aucune mesure, aucun accès disque ni
 * réseau ici : les tests unitaires peuvent tout vérifier sans lancer une
 * analyse ni un navigateur.
 */

/** Un gibioctet, l'unité des budgets mémoire. */
export const GIB = 1024 ** 3;

/** Cible issue du budget produit, et marge de mesure du rendu. */
export const STARTUP_BUDGET_MS = 5_000;
export const ANALYSIS_BUDGET_MS = 30_000;
export const IDLE_MEMORY_BUDGET_BYTES = GIB;
export const RENDER_TARGET_FPS = 60;
/** Tolérance : rAF oscille autour de 59,9 et une machine chargée perd 2 images. */
export const RENDER_BUDGET_FPS = 55;

export type BudgetUnit = "ms" | "bytes" | "fps" | "none";
export type BudgetStatus = "pass" | "fail" | "info" | "skipped";
export type BudgetComparison = "max" | "min" | "none";

export interface BudgetResult {
  id: string;
  label: string;
  category: "démarrage" | "analyse" | "mémoire" | "rendu";
  unit: BudgetUnit;
  measured: number | null;
  limit: number | null;
  target: number | null;
  comparison: BudgetComparison;
  status: BudgetStatus;
  detail: string;
}

export interface BudgetInput {
  startupToDashboardMs?: number | null;
  analysisWallMs?: number | null;
  idleRssBytes?: number | null;
  peakRssBytes?: number | null;
  fps1080p?: number | null;
  fps4k?: number | null;
  render4kSupported?: boolean;
}

export interface PsEntry {
  pid: number;
  ppid: number;
  rssBytes: number;
}

export interface SampleSummary {
  count: number;
  min: number;
  max: number;
  mean: number;
  median: number;
  p95: number;
}

/** Lit la sortie de `ps -axo pid=,ppid=,rss=`. Le RSS est en kibioctets. */
export function parsePsTable(output: string): PsEntry[] {
  const entries: PsEntry[] = [];
  for (const line of output.split("\n")) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 3) continue;
    const pid = Number(fields[0]);
    const ppid = Number(fields[1]);
    const rssKib = Number(fields[2]);
    if (!Number.isInteger(pid) || !Number.isInteger(ppid) || !Number.isFinite(rssKib)) {
      continue;
    }
    entries.push({ pid, ppid, rssBytes: rssKib * 1024 });
  }
  return entries;
}

/**
 * Somme le RSS d'un processus et de tous ses descendants.
 *
 * L'analyse tourne dans un worker enfant du serveur : ignorer l'arbre
 * sous-estimerait le pic mémoire d'un facteur important.
 */
export function sumTreeRss(entries: PsEntry[], rootPid: number): number {
  const children = new Map<number, number[]>();
  const rss = new Map<number, number>();
  for (const entry of entries) {
    rss.set(entry.pid, entry.rssBytes);
    const list = children.get(entry.ppid);
    if (list === undefined) children.set(entry.ppid, [entry.pid]);
    else list.push(entry.pid);
  }
  let total = 0;
  const seen = new Set<number>();
  const stack = [rootPid];
  while (stack.length > 0) {
    const pid = stack.pop();
    if (pid === undefined || seen.has(pid)) continue;
    seen.add(pid);
    total += rss.get(pid) ?? 0;
    const kids = children.get(pid);
    if (kids !== undefined) stack.push(...kids);
  }
  return total;
}

/** Arrondit au centième, pour ne pas publier de bruit de virgule flottante. */
export function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Résumé robuste : une moyenne seule masquerait un pic ou une valeur isolée. */
export function summarizeSamples(samples: number[]): SampleSummary {
  const values = samples.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (values.length === 0) {
    return { count: 0, min: 0, max: 0, mean: 0, median: 0, p95: 0 };
  }
  const sum = values.reduce((total, value) => total + value, 0);
  return {
    count: values.length,
    min: values[0] ?? 0,
    max: values[values.length - 1] ?? 0,
    mean: sum / values.length,
    median: values[Math.floor((values.length - 1) / 2)] ?? 0,
    p95: values[Math.max(0, Math.ceil(values.length * 0.95) - 1)] ?? 0,
  };
}

export function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes)) return "non mesuré";
  if (Math.abs(bytes) >= GIB) return `${round(bytes / GIB)} Gio`;
  if (Math.abs(bytes) >= 1024 ** 2) return `${round(bytes / 1024 ** 2)} Mio`;
  if (Math.abs(bytes) >= 1024) return `${round(bytes / 1024)} Kio`;
  return `${Math.round(bytes)} o`;
}

export function formatValue(value: number | null, unit: BudgetUnit): string {
  if (value === null || !Number.isFinite(value)) return "non mesuré";
  if (unit === "ms") return `${round(value)} ms`;
  if (unit === "bytes") return formatBytes(value);
  if (unit === "fps") return `${round(value, 1)} img/s`;
  return String(round(value));
}

export function formatLimit(limit: number | null, unit: BudgetUnit): string {
  if (limit === null) return "information seulement";
  return formatValue(limit, unit);
}

function maxBudget(
  input: Omit<BudgetResult, "status" | "measured" | "limit" | "target" | "comparison" | "detail">,
  measured: number | null,
  limit: number,
  extra = "",
): BudgetResult {
  let status: BudgetStatus = "skipped";
  let detail = "mesure absente";
  if (measured !== null && Number.isFinite(measured)) {
    status = measured <= limit ? "pass" : "fail";
    detail = `${formatValue(measured, input.unit)} pour un plafond de ${formatValue(limit, input.unit)}${extra}`;
  }
  return { ...input, measured, limit, target: null, comparison: "max", status, detail };
}

function minBudget(
  input: Omit<BudgetResult, "status" | "measured" | "limit" | "target" | "comparison" | "detail">,
  measured: number | null,
  limit: number,
  target: number,
  extra = "",
): BudgetResult {
  let status: BudgetStatus = "skipped";
  let detail = "mesure absente";
  if (measured !== null && Number.isFinite(measured)) {
    status = measured >= limit ? "pass" : "fail";
    detail =
      `${formatValue(measured, input.unit)} pour un plancher de ${formatValue(limit, input.unit)} ` +
      `(cible ${formatValue(target, input.unit)})${extra}`;
  }
  return { ...input, measured, limit, target, comparison: "min", status, detail };
}

function infoBudget(
  input: Omit<BudgetResult, "status" | "measured" | "limit" | "target" | "comparison" | "detail">,
  measured: number | null,
  detail: string,
): BudgetResult {
  return {
    ...input,
    measured,
    limit: null,
    target: null,
    comparison: "none",
    status: measured === null ? "skipped" : "info",
    detail,
  };
}

/** Transforme les mesures brutes en verdicts, sans interprétation cachée. */
export function evaluateBudgets(input: BudgetInput): BudgetResult[] {
  const results: BudgetResult[] = [];

  results.push(
    maxBudget(
      {
        id: "startup.dashboard",
        label: "Démarrage jusqu'au dashboard utilisable",
        category: "démarrage",
        unit: "ms",
      },
      input.startupToDashboardMs ?? null,
      STARTUP_BUDGET_MS,
      " (hors lancement à froid du navigateur et hors préchauffage numba)",
    ),
  );

  results.push(
    maxBudget(
      {
        id: "analysis.4min",
        label: "Analyse d'un morceau de 4 minutes",
        category: "analyse",
        unit: "ms",
      },
      input.analysisWallMs ?? null,
      ANALYSIS_BUDGET_MS,
    ),
  );

  results.push(
    maxBudget(
      {
        id: "memory.idle",
        label: "RSS au repos du serveur et de son worker",
        category: "mémoire",
        unit: "bytes",
      },
      input.idleRssBytes ?? null,
      IDLE_MEMORY_BUDGET_BYTES,
    ),
  );

  results.push(
    infoBudget(
      {
        id: "memory.peak",
        label: "Pic de RSS pendant l'analyse",
        category: "mémoire",
        unit: "bytes",
      },
      input.peakRssBytes ?? null,
      "documenté, aucun seuil dur : il dépend de la durée et du contenu du morceau",
    ),
  );

  results.push(
    minBudget(
      {
        id: "render.1080p",
        label: "Rendu du show en 1920×1080",
        category: "rendu",
        unit: "fps",
      },
      input.fps1080p ?? null,
      RENDER_BUDGET_FPS,
      RENDER_TARGET_FPS,
    ),
  );

  const supported = input.render4kSupported ?? input.fps4k !== null;
  results.push(
    infoBudget(
      {
        id: "render.4k",
        label: "Rendu du show en 3840×2160",
        category: "rendu",
        unit: "fps",
      },
      supported ? input.fps4k ?? null : null,
      supported
        ? "comportement observé, pas de seuil : la qualité s'adapte automatiquement"
        : "non mesuré : environnement sans surface 4K exploitable",
    ),
  );

  return results;
}

export function hasFailure(results: BudgetResult[]): boolean {
  return results.some((result) => result.status === "fail");
}

/** Ligne lisible, alignée, pour la sortie terminal et le résumé CI. */
export function formatBudgetLine(result: BudgetResult): string {
  const icon =
    result.status === "pass"
      ? "OK  "
      : result.status === "fail"
        ? "ÉCHEC"
        : result.status === "info"
          ? "INFO"
          : "—   ";
  return `${icon} ${result.label} : ${formatValue(result.measured, result.unit)} · ${result.detail}`;
}

export function formatReport(results: BudgetResult[]): string {
  const lines = ["", "Budget de performance", "===================="];
  for (const result of results) lines.push(formatBudgetLine(result));
  const failures = results.filter((result) => result.status === "fail").length;
  const skipped = results.filter((result) => result.status === "skipped").length;
  lines.push("");
  if (failures > 0) lines.push(`${failures} budget(s) dépassé(s), ${skipped} mesure(s) absente(s).`);
  else if (skipped > 0) lines.push(`Budgets respectés, ${skipped} mesure(s) absente(s).`);
  else lines.push("Tous les budgets mesurés sont respectés.");
  lines.push("");
  return lines.join("\n");
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = sortValue((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

/** JSON à clés triées : deux mesures identiques produisent les mêmes octets. */
export function stableStringify(value: unknown): string {
  return `${JSON.stringify(sortValue(value), null, 2)}\n`;
}
