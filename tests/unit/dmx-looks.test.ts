/**
 * Tests des looks DMX tenus.
 *
 * Un look doit rester lisible pendant une phrase, changer à la frontière, ne
 * jamais se répéter deux phrases de suite et se fondre depuis le précédent. Le
 * tout reste une fonction pure de la graine, de la scène et de la phrase.
 */

import { describe, expect, test } from "bun:test";

import {
  blendContrast,
  CALM_LOOKBOOK,
  CALM_SOLO_LOOKBOOK,
  LOOKS,
  LOOK_NAMES,
  lookAt,
  lookAtCue,
  lookByName,
  lookForPhrase,
  lookIndexAt,
  lookNameForRole,
  lookbookForRole,
  ROLE_LOOKBOOKS,
  soloLookAtCue,
  soloLookNameForRole,
  soloLookbookForRole,
  SOLO_LOOKBOOKS,
  SOLO_LOOK_NAMES,
  type CueLookStep,
  type LookInput,
} from "../../src/core/dmx/looks";
import type { SceneRole } from "../../src/core/show";
import { TUNING } from "../../src/core/dmx/tuning";

function input(overrides: Partial<LookInput> = {}): LookInput {
  return {
    seed: 7,
    sceneIndex: 2,
    beatIndex: 0,
    phraseIndex: 3,
    beatInPhrase: 0,
    phraseBeats: 16,
    ...overrides,
  };
}

describe("lookAt", () => {
  test("garde le même look pendant toute la phrase", () => {
    const debut = lookAt(input({ beatInPhrase: 0 }));
    const milieu = lookAt(input({ beatInPhrase: 7 }));
    const fin = lookAt(input({ beatInPhrase: 15.9 }));

    expect(milieu.current.name).toBe(debut.current.name);
    expect(fin.current.name).toBe(debut.current.name);
    expect(milieu.previous.name).toBe(debut.previous.name);
  });

  test("change à la frontière de phrase", () => {
    const avant = lookAt(input({ phraseIndex: 3, beatInPhrase: 15 }));
    const apres = lookAt(input({ phraseIndex: 4, beatInPhrase: 0 }));

    expect(apres.current.name).not.toBe(avant.current.name);
    expect(apres.previous.name).toBe(avant.current.name);
  });

  test("ne rejoue jamais le même look deux phrases de suite", () => {
    for (const seed of [1, 7, 42]) {
      for (const sceneIndex of [0, 2]) {
        for (let phraseIndex = 1; phraseIndex <= 80; phraseIndex += 1) {
          const state = lookAt(input({ seed, sceneIndex, phraseIndex, beatInPhrase: 8 }));

          expect(state.current.name).not.toBe(state.previous.name);
        }
      }
    }
  });

  test("fond de zéro à un sur la transition, puis reste à un", () => {
    const debut = lookAt(input({ beatInPhrase: 0 }));
    const milieu = lookAt(input({ beatInPhrase: TUNING.lookTransitionBeats / 2 }));
    const fin = lookAt(input({ beatInPhrase: TUNING.lookTransitionBeats }));
    const apres = lookAt(input({ beatInPhrase: 12 }));

    expect(debut.mix).toBe(0);
    expect(milieu.mix).toBeCloseTo(0.5, 9);
    expect(fin.mix).toBe(1);
    expect(apres.mix).toBe(1);
  });

  test("la première phrase n'a rien à fondre", () => {
    const state = lookAt(input({ phraseIndex: 0, beatInPhrase: 0 }));

    expect(state.mix).toBe(1);
    expect(state.previous.name).toBe(state.current.name);
  });

  test("retombe sur des phrases de seize temps sans grille", () => {
    const premiere = lookAt({ seed: 1, sceneIndex: 0, beatIndex: 0 });
    const suivante = lookAt({ seed: 1, sceneIndex: 0, beatIndex: 16 });

    expect(premiere.phraseBeats).toBe(16);
    expect(suivante.phraseIndex).toBe(1);
    expect(suivante.current.name).not.toBe(premiere.current.name);
  });

  test("reste déterministe", () => {
    const entree = input({ beatInPhrase: 0.75 });

    expect(lookAt(entree)).toEqual(lookAt(entree));
    expect(lookForPhrase(7, 2, 5)).toEqual(lookForPhrase(7, 2, 5));
    expect(lookIndexAt(7, 2, 5)).toBe(lookIndexAt(7, 2, 5));
  });
});

describe("vocabulaire des looks", () => {
  test("les noms sont uniques et complets", () => {
    expect(new Set(LOOK_NAMES).size).toBe(LOOK_NAMES.length);
    expect(LOOK_NAMES.length).toBe(LOOKS.length);
    expect(LOOK_NAMES).toContain("nappe");
    expect(LOOK_NAMES).toContain("mono");
  });

  test("chaque look porte un contraste fini et positif", () => {
    for (const look of LOOKS) {
      expect(Number.isFinite(look.contrast.negative)).toBe(true);
      expect(Number.isFinite(look.contrast.solo)).toBe(true);
      expect(Number.isFinite(look.contrast.accentWhite)).toBe(true);
      expect(look.contrast.negative).toBeGreaterThanOrEqual(0);
      expect(look.contrast.solo).toBeGreaterThanOrEqual(0);
      expect(look.contrast.accentWhite).toBeGreaterThanOrEqual(0);
    }
  });

  test("le biais de contraste s'interpole pendant le fondu", () => {
    const previous = { negative: 0, solo: 2, accentWhite: 0 };
    const current = { negative: 2, solo: 0, accentWhite: 2 };
    const milieu = blendContrast(previous, current, 0.5);

    expect(milieu).toEqual({ negative: 1, solo: 1, accentWhite: 1 });
    expect(blendContrast(previous, current, 0)).toEqual(previous);
    expect(blendContrast(previous, current, 1)).toEqual(current);
  });
});

describe("looks par rôle et par cue", () => {
  const ROLES: readonly SceneRole[] = [
    "intro",
    "couplet",
    "montee",
    "refrain",
    "drop",
    "finale",
  ];
  const REST_LOOKS = ["nappe", "respiration", "mono"] as const;

  test("chaque rôle a un lookbook multi et solo valide", () => {
    for (const role of ROLES) {
      expect(ROLE_LOOKBOOKS[role].length).toBeGreaterThan(0);
      for (const name of ROLE_LOOKBOOKS[role]) expect(LOOK_NAMES).toContain(name);
      expect(SOLO_LOOKBOOKS[role].length).toBeGreaterThan(0);
      for (const name of SOLO_LOOKBOOKS[role]) expect(SOLO_LOOK_NAMES).toContain(name);
    }
  });

  test("un cue de refrain ou de drop ne reçoit jamais un look de repos", () => {
    for (const role of ["refrain", "drop"] as const) {
      for (let seed = 0; seed < 40; seed += 1) {
        for (let phraseIndex = 0; phraseIndex < 12; phraseIndex += 1) {
          const name = lookNameForRole({
            role,
            seed,
            cueIndex: phraseIndex % 5,
            phraseIndex,
          });
          expect(ROLE_LOOKBOOKS[role]).toContain(name);
          expect(REST_LOOKS).not.toContain(name);
        }
      }
    }
  });

  test("un couplet calme prend le lookbook de repos", () => {
    expect(lookbookForRole("couplet", "calme")).toEqual(CALM_LOOKBOOK);
    expect(soloLookbookForRole("couplet", "sombre")).toEqual(CALM_SOLO_LOOKBOOK);
    expect(lookbookForRole("couplet", "pulse")).toEqual(ROLE_LOOKBOOKS.couplet);
    expect(lookbookForRole("refrain", "calme")).toEqual(ROLE_LOOKBOOKS.refrain);
  });

  test("le tirage par rôle est déterministe et ne répète jamais le look précédent", () => {
    for (const role of ROLES) {
      let previous: string | null = null;
      let previousSolo: string | null = null;
      for (let phraseIndex = 0; phraseIndex < 30; phraseIndex += 1) {
        const input = { role, mood: "pulse" as const, seed: 7, cueIndex: 3, phraseIndex };
        const name = lookNameForRole(input);
        const solo = soloLookNameForRole(input);
        expect(lookNameForRole(input)).toBe(name);
        expect(soloLookNameForRole(input)).toBe(solo);
        if (previous !== null) expect(name).not.toBe(previous);
        if (previousSolo !== null) expect(solo).not.toBe(previousSolo);
        previous = name;
        previousSolo = solo;
      }
    }
  });

  test("les lookbooks se varient dans le temps", () => {
    for (const role of ROLES) {
      const seen = new Set<string>();
      for (let phraseIndex = 0; phraseIndex < 40; phraseIndex += 1) {
        seen.add(lookNameForRole({ role, seed: 11, cueIndex: 2, phraseIndex }));
      }
      expect(seen.size).toBeGreaterThan(1);
    }
  });

  test("lookAtCue suit la séquence du cue et fond depuis l'étape précédente", () => {
    const steps: CueLookStep[] = [
      {
        start: 10,
        end: 14,
        phraseIndex: 4,
        look: "nappe",
        solo: "pose",
        movement: "balayage",
      },
      {
        start: 14,
        end: 18,
        phraseIndex: 5,
        look: "coupe",
        solo: "bascule",
        movement: "cercle",
      },
    ];
    const cue = { start: 10, end: 18, looks: steps };

    const first = lookAtCue(cue, 12, 0.5);
    expect(first.current.name).toBe("nappe");
    expect(first.previous.name).toBe("nappe");
    expect(first.mix).toBe(1);
    expect(first.phraseIndex).toBe(4);

    const debut = lookAtCue(cue, 14, 0.5);
    expect(debut.current.name).toBe("coupe");
    expect(debut.current.movement).toBe("cercle");
    expect(debut.previous.name).toBe("nappe");
    expect(debut.mix).toBe(0);
    expect(debut.beatInPhrase).toBe(0);

    const milieu = lookAtCue(
      cue,
      14 + (TUNING.lookTransitionBeats * 0.5) / 2,
      0.5,
    );
    expect(milieu.mix).toBeCloseTo(0.5, 9);
    expect(lookAtCue(cue, 17, 0.5).mix).toBe(1);
    expect(lookAtCue(cue, 17, 0.5)).toEqual(lookAtCue(cue, 17, 0.5));
  });

  test("soloLookAtCue suit sa propre séquence solo", () => {
    const cue = {
      start: 0,
      end: 8,
      looks: [
        {
          start: 0,
          end: 4,
          phraseIndex: 0,
          look: "nappe",
          solo: "pose",
          movement: "balayage",
        },
        {
          start: 4,
          end: 8,
          phraseIndex: 1,
          look: "coupe",
          solo: "bascule",
          movement: "vague",
        },
      ] as CueLookStep[],
    };

    expect(soloLookAtCue(cue, 2, 0.5).current.name).toBe("pose");
    const transition = soloLookAtCue(cue, 4, 0.5);
    expect(transition.current.name).toBe("bascule");
    expect(transition.previous.name).toBe("pose");
    expect(transition.mix).toBe(0);
    expect(soloLookAtCue(cue, 7, 0.5).mix).toBe(1);
  });

  test("un cue sans looks lève une erreur explicite", () => {
    expect(() => lookAtCue({ start: 0, end: 2, looks: [] }, 1)).toThrow();
    expect(() => soloLookAtCue({ start: 0, end: 2, looks: [] }, 1)).toThrow();
  });

  test("lookByName retrouve un look du vocabulaire", () => {
    expect(lookByName("mono").name).toBe("mono");
    expect(LOOKS.every((look) => lookByName(look.name).name === look.name)).toBe(true);
  });
});
