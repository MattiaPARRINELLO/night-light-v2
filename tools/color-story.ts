/**
 * Mesure de l'histoire des couleurs (#274).
 *
 * Sur le corpus de référence, ce rapport relève :
 * - l'identité de teinte et d'accent entre occurrences d'un même groupe ou thème ;
 * - le voyage de teinte par section du plan ;
 * - le contraste de teinte à la reprise après un temps calme ;
 * - le voyage de teinte et la part de blanc par section du show monolight.
 *
 *     bun tools/color-story.ts
 *
 * Le corpus est mis en cache par le harnais de mesure ; aucun état n'est écrit.
 */

import { measureMonolight, MONOLIGHT_SECTIONS } from "../src/core/dmx/monolight";
import { buildShowPlan, type Scene } from "../src/core/show";
import type { Analysis } from "../src/types";
import { corpusAnalyses } from "../tests/support/corpus";

function shortestDelta(from: number, to: number): number {
  return ((((to - from) % 360) + 540) % 360) - 180;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function sectionOf(analysis: Analysis, scene: Scene): string {
  const section = analysis.sections.find(
    (candidate) => scene.start >= candidate.start - 1e-6 && scene.start < candidate.end - 1e-6,
  );
  return section === undefined ? "hors section" : section.label;
}

interface IdentityRow {
  track: string;
  key: string;
  occurrences: number;
  hues: number;
  accents: number;
  hueDeviation: number;
}

function identityRows(track: string, analysis: Analysis, scenes: readonly Scene[]): IdentityRow[] {
  const groups = new Map<string, Scene[]>();
  for (const scene of scenes) {
    const key =
      scene.refrain !== undefined
        ? `thème:${scene.refrain.key}`
        : scene.group !== undefined
          ? `groupe:${scene.group}`
          : null;
    if (key === null) continue;
    const list = groups.get(key) ?? [];
    list.push(scene);
    groups.set(key, list);
  }
  const rows: IdentityRow[] = [];
  for (const [key, list] of groups) {
    if (list.length < 2) continue;
    const reference = list[0]!.palette.hue;
    const deviation = Math.max(
      ...list.map((scene) => Math.abs(shortestDelta(reference, scene.palette.hue))),
    );
    rows.push({
      track,
      key,
      occurrences: list.length,
      hues: new Set(list.map((scene) => scene.palette.hue)).size,
      accents: new Set(list.map((scene) => scene.palette.accent)).size,
      hueDeviation: round1(deviation),
    });
  }
  return rows;
}

function sectionTravel(
  analysis: Analysis,
  scenes: readonly Scene[],
): Map<string, { scenes: number; travelDeg: number; hues: number }> {
  const out = new Map<string, { scenes: number; travelDeg: number; hues: number }>();
  const lastBySection = new Map<string, number>();
  for (const scene of scenes) {
    const label = sectionOf(analysis, scene);
    const entry = out.get(label) ?? { scenes: 0, travelDeg: 0, hues: 0 };
    entry.scenes += 1;
    const last = lastBySection.get(label);
    if (last !== undefined) {
      entry.travelDeg += Math.abs(shortestDelta(last, scene.palette.hue));
    }
    lastBySection.set(label, scene.palette.hue);
    entry.hues = new Set(
      scenes
        .filter((candidate) => sectionOf(analysis, candidate) === label)
        .map((candidate) => candidate.palette.hue),
    ).size;
    out.set(label, entry);
  }
  return out;
}

function calmContrast(scenes: readonly Scene[]): number | null {
  let max: number | null = null;
  for (let index = 1; index < scenes.length; index += 1) {
    const previous = scenes[index - 1]!;
    const scene = scenes[index]!;
    if (previous.mood !== "calme" || scene.mood === "calme") continue;
    const gap = Math.abs(shortestDelta(previous.palette.hue, scene.palette.hue));
    max = max === null ? gap : Math.max(max, gap);
  }
  return max === null ? null : round1(max);
}

function main(): number {
  const tracks = corpusAnalyses();
  console.log("=== Identité de teinte et d'accent entre occurrences ===");
  console.log("piste                  clé                    occ. teintes accents écart°");
  for (const track of tracks) {
    const plan = buildShowPlan(track.analysis, false, undefined, { dramaturgy: true });
    for (const row of identityRows(track.name, track.analysis, plan.scenes)) {
      console.log(
        `${row.track.padEnd(22)} ${row.key.padEnd(22)} ${String(row.occurrences).padStart(4)} ` +
          `${String(row.hues).padStart(7)} ${String(row.accents).padStart(7)} ${row.hueDeviation.toFixed(1).padStart(6)}`,
      );
    }
  }

  console.log("\n=== Voyage de teinte par section du plan ===");
  console.log("piste                  section                scènes voyage° teintes");
  for (const track of tracks) {
    const plan = buildShowPlan(track.analysis, false, undefined, { dramaturgy: true });
    const travel = sectionTravel(track.analysis, plan.scenes);
    for (const [label, entry] of travel) {
      console.log(
        `${track.name.padEnd(22)} ${label.padEnd(22)} ${String(entry.scenes).padStart(6)} ` +
          `${entry.travelDeg.toFixed(1).padStart(7)} ${String(entry.hues).padStart(7)}`,
      );
    }
    const calm = calmContrast(plan.scenes);
    if (calm !== null) console.log(`${track.name.padEnd(22)} contraste max après calme : ${calm.toFixed(1)}°`);
  }

  console.log("\n=== Show monolight : voyage de teinte et part de blanc par section ===");
  const mono = measureMonolight({ seed: 7 });
  console.log("section     voyage° part de blanc  blanc ponctuel");
  for (const section of mono.sections) {
    const spec = MONOLIGHT_SECTIONS.find((candidate) => candidate.name === section.name);
    console.log(
      `${section.name.padEnd(11)} ${section.hue.travelDeg.toFixed(1).padStart(7)} ` +
        `${(section.whiteShare * 100).toFixed(1).padStart(12)} % ` +
        `${(section.whitePunctuationShare * 100).toFixed(1).padStart(13)} % ` +
        `(dominante ${spec?.palette.hue ?? 0}°)`,
    );
  }
  return 0;
}

if (import.meta.main) process.exit(main());
