/**
 * Garde-fou du corpus long de référence (issue #278).
 *
 * La CI standard ne génère ni n'analyse ce corpus lourd. On vérifie seulement
 * le manifeste versionné : durées de 3 à 6 minutes, au moins deux structures
 * contrastées et un instrumental, segments continus jusqu'à la fin.
 */

import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";

import { DRAMA_MANIFEST, readDramaManifest } from "../support/drama_corpus";

describe("manifeste du corpus de dramaturgie", () => {
  const entries = readDramaManifest(DRAMA_MANIFEST);

  test("le manifeste versionné et son générateur existent", () => {
    expect(existsSync(DRAMA_MANIFEST)).toBe(true);
    expect(existsSync("tests/support/make_drama_corpus.py")).toBe(true);
  });

  test("au moins quatre pistes de 3 à 6 minutes aux noms uniques", () => {
    expect(entries.length).toBeGreaterThanOrEqual(4);
    expect(new Set(entries.map((entry) => entry.name)).size).toBe(entries.length);
    for (const entry of entries) {
      expect(entry.duration).toBeGreaterThanOrEqual(180);
      expect(entry.duration).toBeLessThanOrEqual(360);
      expect(entry.bpm).toBeGreaterThan(0);
      expect(entry.segments.length).toBeGreaterThan(0);
    }
  });

  test("couvre deux structures contrastées et un instrumental", () => {
    const structures = new Set(entries.map((entry) => entry.structure));
    expect(structures.size).toBeGreaterThanOrEqual(2);
    expect(entries.some((entry) => entry.instrumental)).toBe(true);
    expect(entries.some((entry) => entry.structure === "couplet-refrain")).toBe(true);
    expect(entries.some((entry) => entry.structure === "montees-drops")).toBe(true);
    expect(entries.some((entry) => entry.structure === "lineaire")).toBe(true);
  });

  test("les segments couvrent exactement la durée de chaque piste", () => {
    for (const entry of entries) {
      const ordered = [...entry.segments].sort((left, right) => left.start - right.start);
      expect(ordered[0]!.start).toBeCloseTo(0, 6);
      expect(ordered[ordered.length - 1]!.end).toBeCloseTo(entry.duration, 6);
      for (let index = 0; index < ordered.length; index += 1) {
        const segment = ordered[index]!;
        expect(segment.end).toBeGreaterThan(segment.start);
        expect(segment.energy).toBeGreaterThanOrEqual(0);
        expect(segment.energy).toBeLessThanOrEqual(1);
        if (index > 0) {
          expect(segment.start).toBeCloseTo(ordered[index - 1]!.end, 6);
        }
      }
    }
  });
});
