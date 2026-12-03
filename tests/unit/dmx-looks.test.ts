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
  LOOKS,
  LOOK_NAMES,
  lookAt,
  lookForPhrase,
  lookIndexAt,
  type LookInput,
} from "../../src/core/dmx/looks";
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
