/**
 * Tests du harnais de performance : parsing, calculs de budgets, JSON stable.
 *
 * Aucune analyse ni navigateur ici : le harnais réel est vérifié par
 * `bun run perf:budget`, ces tests couvrent la logique qui décide des verdicts.
 */

import { describe, expect, test } from "bun:test";

import {
  evaluateBudgets,
  formatBytes,
  formatValue,
  GIB,
  hasFailure,
  parsePsTable,
  round,
  stableStringify,
  sumTreeRss,
  summarizeSamples,
  type BudgetResult,
} from "../../scripts/perf/budget.ts";

describe("parsing de ps", () => {
  test("lit pid, ppid et RSS en kibioctets", () => {
    const entries = parsePsTable("  101     1  2048\n  202   101  4096\n  303   202  1024\n");
    expect(entries).toEqual([
      { pid: 101, ppid: 1, rssBytes: 2048 * 1024 },
      { pid: 202, ppid: 101, rssBytes: 4096 * 1024 },
      { pid: 303, ppid: 202, rssBytes: 1024 * 1024 },
    ]);
  });

  test("ignore les lignes vides ou malformées", () => {
    const entries = parsePsTable("\n  x 1 2\n  1 2\n  7  1  512\n");
    expect(entries).toHaveLength(1);
    expect(entries[0]?.pid).toBe(7);
  });
});

describe("somme du RSS par arbre", () => {
  const entries = [
    { pid: 1, ppid: 0, rssBytes: 100 },
    { pid: 2, ppid: 1, rssBytes: 200 },
    { pid: 3, ppid: 2, rssBytes: 300 },
    { pid: 4, ppid: 1, rssBytes: 400 },
    { pid: 5, ppid: 99, rssBytes: 999 },
  ];

  test("additionne le processus et tous ses descendants", () => {
    expect(sumTreeRss(entries, 1)).toBe(1000);
  });

  test("part d'un sous-arbre sans remonter au parent", () => {
    expect(sumTreeRss(entries, 2)).toBe(500);
  });

  test("renvoie zéro pour un pid absent", () => {
    expect(sumTreeRss(entries, 42)).toBe(0);
  });
});

describe("résumé d'échantillons", () => {
  test("calcule min, max, médiane et p95", () => {
    const summary = summarizeSamples([4, 1, 3, 2, 100]);
    expect(summary.count).toBe(5);
    expect(summary.min).toBe(1);
    expect(summary.max).toBe(100);
    expect(summary.median).toBe(3);
    expect(summary.p95).toBe(100);
  });

  test("gère une liste vide sans NaN", () => {
    expect(summarizeSamples([])).toEqual({
      count: 0,
      min: 0,
      max: 0,
      mean: 0,
      median: 0,
      p95: 0,
    });
  });
});

describe("budgets", () => {
  const good = {
    startupToDashboardMs: 2_400,
    analysisWallMs: 12_000,
    idleRssBytes: 600 * 1024 ** 2,
    peakRssBytes: 900 * 1024 ** 2,
    fps1080p: 59.9,
    fps4k: 31,
    render4kSupported: true,
  };

  test("tous les budgets respectés donnent pass ou info", () => {
    const results = evaluateBudgets(good);
    expect(results.find((result) => result.id === "startup.dashboard")?.status).toBe("pass");
    expect(results.find((result) => result.id === "analysis.4min")?.status).toBe("pass");
    expect(results.find((result) => result.id === "memory.idle")?.status).toBe("pass");
    expect(results.find((result) => result.id === "memory.peak")?.status).toBe("info");
    expect(results.find((result) => result.id === "render.1080p")?.status).toBe("pass");
    expect(results.find((result) => result.id === "render.4k")?.status).toBe("info");
    expect(hasFailure(results)).toBe(false);
  });

  test("dépasser le démarrage, l'analyse ou le repos échoue", () => {
    const results = evaluateBudgets({
      ...good,
      startupToDashboardMs: 5_001,
      analysisWallMs: 30_001,
      idleRssBytes: GIB + 1,
    });
    const statuses = new Map(results.map((result) => [result.id, result.status]));
    expect(statuses.get("startup.dashboard")).toBe("fail");
    expect(statuses.get("analysis.4min")).toBe("fail");
    expect(statuses.get("memory.idle")).toBe("fail");
    expect(hasFailure(results)).toBe(true);
  });

  test("la mémoire au repos tolère le plafond exact", () => {
    const results = evaluateBudgets({ ...good, idleRssBytes: GIB });
    expect(results.find((result) => result.id === "memory.idle")?.status).toBe("pass");
  });

  test("le rendu 1080p accepte la marge de mesure et refuse sous 55", () => {
    const pass = evaluateBudgets({ ...good, fps1080p: 55 });
    const fail = evaluateBudgets({ ...good, fps1080p: 54.9 });
    expect(pass.find((result) => result.id === "render.1080p")?.status).toBe("pass");
    expect(fail.find((result) => result.id === "render.1080p")?.status).toBe("fail");
  });

  test("une mesure absente est skipped, pas un échec", () => {
    const results = evaluateBudgets({});
    expect(results.every((result) => result.status === "skipped")).toBe(true);
    expect(hasFailure(results)).toBe(false);
  });

  test("un 4K non supporté reste une information absente", () => {
    const results = evaluateBudgets({ ...good, fps4k: null, render4kSupported: false });
    const fourK = results.find((result) => result.id === "render.4k");
    expect(fourK?.status).toBe("skipped");
    expect(fourK?.measured).toBeNull();
  });
});

describe("formatage et sérialisation", () => {
  test("formate les octets en unités lisibles", () => {
    expect(formatBytes(GIB)).toBe("1 Gio");
    expect(formatBytes(512 * 1024 ** 2)).toBe("512 Mio");
    expect(formatBytes(2_048)).toBe("2 Kio");
    expect(formatBytes(null)).toBe("non mesuré");
  });

  test("formate les millisecondes et les images par seconde", () => {
    expect(formatValue(1_234.56, "ms")).toBe("1234.56 ms");
    expect(formatValue(59.94, "fps")).toBe("59.9 img/s");
    expect(round(1.2345, 2)).toBe(1.23);
  });

  test("sérialise les clés dans un ordre stable", () => {
    const first = stableStringify({ b: 2, a: { d: 4, c: 3 } });
    const second = stableStringify({ a: { c: 3, d: 4 }, b: 2 });
    expect(first).toBe(second);
    expect(first.indexOf('"a"')).toBeLessThan(first.indexOf('"b"'));
  });

  test("le document de résultat garde la forme attendue", () => {
    const results: BudgetResult[] = evaluateBudgets({ startupToDashboardMs: 1_000 });
    const document = {
      schemaVersion: 1,
      kind: "night-light-performance-budget",
      budgets: results,
    };
    const parsed = JSON.parse(stableStringify(document)) as typeof document;
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.kind).toBe("night-light-performance-budget");
    expect(Array.isArray(parsed.budgets)).toBe(true);
    expect(parsed.budgets[0]?.id).toBe("startup.dashboard");
  });
});
