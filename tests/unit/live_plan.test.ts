import { describe, expect, it } from "bun:test";
import { buildLivePlan } from "../../src/core/livePlan";
import { cueAt } from "../../src/core/score";
import { DROP_PLATEAU_FAMILIES } from "../../src/core/show";

describe("plan du mode direct", () => {
  it("produit des scènes continues qui couvrent des heures", () => {
    const plan = buildLivePlan(42);
    expect(plan.scenes.length).toBeGreaterThan(100);
    expect(plan.profile).toBe("dynamic");
    expect(plan.duration).toBeGreaterThanOrEqual(60 * 60);
    expect(plan.scenes[0]?.index).toBe(0);
    expect(plan.scenes[0]?.start).toBe(0);
    for (let index = 1; index < plan.scenes.length; index += 1) {
      const previous = plan.scenes[index - 1]!;
      const scene = plan.scenes[index]!;
      expect(scene.index).toBe(index);
      expect(scene.start).toBeCloseTo(previous.end, 3);
      expect(scene.end).toBeGreaterThan(scene.start);
    }
  });

  it("varie les familles et ne les répète pas d'affilée", () => {
    const plan = buildLivePlan(42);
    const families = new Set(plan.scenes.map((scene) => scene.family));
    expect(families.size).toBeGreaterThan(15);
    for (let index = 1; index < plan.scenes.length; index += 1) {
      expect(plan.scenes[index]!.family).not.toBe(plan.scenes[index - 1]!.family);
    }
  });

  it("un drop du direct déploie un plateau de concert", () => {
    const plan = buildLivePlan(42);
    const plateaux = new Set(Object.values(DROP_PLATEAU_FAMILIES));
    const drops = plan.scenes.filter((scene) => scene.role === "drop");
    expect(drops.length).toBeGreaterThan(0);
    for (const scene of drops) {
      expect(plateaux.has(scene.family)).toBe(true);
    }
  });

  it("change de palette par blocs", () => {
    const plan = buildLivePlan(42);
    const hues = new Set(plan.scenes.map((scene) => scene.palette.hue));
    expect(hues.size).toBeGreaterThan(3);
  });

  it("est déterministe pour une même graine", () => {
    const a = buildLivePlan(7);
    const b = buildLivePlan(7);
    expect(a.scenes.slice(0, 50)).toEqual(b.scenes.slice(0, 50));
  });

  it("change de progression avec la graine", () => {
    const a = buildLivePlan(1);
    const b = buildLivePlan(2);
    expect(a.scenes[1]).not.toEqual(b.scenes[1]);
  });

  it("porte une partition continue même sans analyse", () => {
    const plan = buildLivePlan(42);
    const score = plan.score;
    expect(score).toBeDefined();
    expect(score!.cues).toHaveLength(plan.scenes.length);
    expect(score!.phraseLevel).toBe("4");
    expect(score!.cues[0]!.start).toBe(0);
    expect(score!.cues.at(-1)!.end).toBeCloseTo(plan.duration, 3);
    for (const cue of score!.cues) {
      expect(cue.gestures.length).toBeGreaterThan(0);
    }
    const time = 100;
    const scene = plan.scenes.find((candidate) => time >= candidate.start && time < candidate.end)!;
    expect(cueAt(score!, time).role).toBe(scene.role);
  });
});
