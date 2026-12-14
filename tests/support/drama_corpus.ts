/**
 * Accès au corpus de référence long de la dramaturgie.
 *
 * Le manifeste `tests/support/drama_corpus.json` est versionné : il décrit
 * quatre pistes de 3 à 6 minutes, dont deux structures contrastées et un
 * instrumental. L'audio et les analyses sont régénérés hors git par
 * `tests/support/make_drama_corpus.py` dans `tests/fixtures/drama-corpus/`.
 *
 * Ce corpus lourd n'entre jamais dans la CI standard : seuls le manifeste et
 * les réducteurs sont testés unitairement.
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import type { Analysis } from "../../src/types";
import type { PlanTrack } from "./plan_corpus";

const ROOT = resolve(import.meta.dir, "../..");
export const DRAMA_MANIFEST = join(ROOT, "tests/support/drama_corpus.json");
export const DRAMA_CORPUS_DIR = join(ROOT, "tests/fixtures/drama-corpus");

export interface DramaSegment {
  role: string;
  start: number;
  end: number;
  energy: number;
  drums: number;
  pad: number;
  noise: number;
  build?: boolean;
}

export interface DramaCorpusEntry {
  name: string;
  titre: string;
  duration: number;
  bpm: number;
  seed: number;
  meter: 3 | 4;
  structure: string;
  instrumental: boolean;
  description: string;
  segments: DramaSegment[];
}

/** Lit et valide légèrement le manifeste versionné du corpus long. */
export function readDramaManifest(path = DRAMA_MANIFEST): DramaCorpusEntry[] {
  if (!existsSync(path)) throw new Error(`manifeste dramatique absent : ${path}`);
  const entries = JSON.parse(readFileSync(path, "utf8")) as DramaCorpusEntry[];
  if (!Array.isArray(entries)) throw new Error(`manifeste dramatique invalide : ${path}`);
  return entries;
}

function staleAnalysis(directory: string, entry: DramaCorpusEntry): boolean {
  const wavPath = join(directory, `${entry.name}.wav`);
  const jsonPath = join(directory, `${entry.name}.json`);
  if (!existsSync(jsonPath)) return true;
  if (!existsSync(wavPath)) return true;
  return statSync(jsonPath).mtimeMs < statSync(wavPath).mtimeMs;
}

/** Génère (si besoin) le corpus long et ses analyses dans `directory`. */
export function ensureDramaCorpus(directory = DRAMA_CORPUS_DIR): string {
  const entries = readDramaManifest();
  const destinationManifest = join(directory, "manifest.json");
  const needsBuild =
    !existsSync(destinationManifest) || entries.some((entry) => staleAnalysis(directory, entry));
  if (!needsBuild) return directory;
  const result = spawnSync(
    "uv",
    ["run", "python", "tests/support/make_drama_corpus.py", directory],
    { cwd: ROOT, stdio: "inherit" },
  );
  if (result.status !== 0) throw new Error("génération du corpus dramatique impossible");
  return directory;
}

/** Charge les analyses du corpus long, dans l'ordre du manifeste. */
export function loadDramaCorpusAnalyses(directory = DRAMA_CORPUS_DIR): PlanTrack[] {
  const root = ensureDramaCorpus(directory);
  return readDramaManifest().map((entry) => ({
    name: entry.name,
    analysis: JSON.parse(readFileSync(join(root, `${entry.name}.json`), "utf8")) as Analysis,
    source: "corpus" as const,
  }));
}
