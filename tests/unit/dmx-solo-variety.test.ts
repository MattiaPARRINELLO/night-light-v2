/**
 * Tests de la variété temporelle du show solo.
 *
 * Le vocabulaire solo passe de cinq à sept motifs : `eclat` (frappe brève
 * syncopée sur les temps) et `onde` (marée lente de luminosité sur deux
 * phrases). Ces tests vérifient que les deux motifs ont une signature
 * distincte des anciens, qu'ils sont réellement tirés par les lookbooks de
 * couplet, montée, refrain et drop, et que le vocabulaire multi-appareils
 * n'a pas bougé.
 */

import { describe, expect, test } from "bun:test";

import {
  AMBIENT_PATTERNS,
  ambientLook,
  soloAmbientLook,
  type SoloAmbientPattern,
} from "../../src/core/dmx/ambient";
import {
  LOOK_NAMES,
  ROLE_LOOKBOOKS,
  SOLO_LOOK_NAMES,
  soloLookNameForRole,
} from "../../src/core/dmx/looks";
import { measureMonolight } from "../../src/core/dmx/monolight";
import type { FrameState } from "../../src/core/families/types";
import type { Palette, SceneRole } from "../../src/core/show";

function palette(overrides: Partial<Palette> = {}): Palette {
  return {
    name: "test",
    hue: 200,
    accent: 320,
    spread: 40,
    saturation: 0.8,
    lightness: 0.6,
    ...overrides,
  };
}

function frame(overrides: Partial<FrameState> = {}): FrameState {
  return {
    t: 0,
    width: 100,
    height: 100,
    dpr: 1,
    scene: {
      index: 0,
      start: 0,
      end: 60,
      family: "beams",
      variant: "tunnel",
      backdrop: "waves",
      palette: palette(),
      intensity: 0.8,
      fadeIn: 1,
      fadeOut: 1,
      mood: "pulse",
      role: "couplet",
      reason: "section",
    },
    palette: palette(),
    energy: 0.8,
    bass: 0.8,
    mid: 0.5,
    high: 0.5,
    beat: 0.9,
    beatPhase: 0,
    beatIndex: 0,
    build: 0,
    buildStrength: 0,
    drop: 0,
    beatAge: Infinity,
    dropAge: Infinity,
    surge: 0,
    intensity: 1,
    alpha: 1,
    reduced: false,
    quality: 1,
    seed: 7,
    frame: 0,
    ...overrides,
  };
}

function lookAt(pattern: SoloAmbientPattern, beatIndex: number, beatPhase: number) {
  return soloAmbientLook({ frame: frame({ beatIndex, beatPhase }), pattern });
}

/** Signature temporelle d'un motif : le dimmer sur deux périodes de 32 temps. */
function signature(pattern: SoloAmbientPattern): number[] {
  const values: number[] = [];
  for (let beat = 0; beat < 64; beat += 1) {
    values.push(lookAt(pattern, beat, 0).dimmerScale);
    values.push(lookAt(pattern, beat, 0.5).dimmerScale);
  }
  return values;
}

describe("vocabulaire solo élargi", () => {
  test("les sept motifs solo sont présents, anciens compris", () => {
    expect(SOLO_LOOK_NAMES).toEqual([
      "pose",
      "pouls",
      "bascule",
      "derive",
      "respiration",
      "eclat",
      "onde",
    ]);
  });

  test("chaque motif reste borné et garde la teinte de la palette", () => {
    for (const pattern of SOLO_LOOK_NAMES) {
      for (let beat = 0; beat < 40; beat += 1) {
        for (const phase of [0, 0.25, 0.5, 0.75]) {
          const look = lookAt(pattern, beat, phase);
          expect(Number.isFinite(look.dimmerScale)).toBe(true);
          expect(look.dimmerScale).toBeGreaterThanOrEqual(0);
          expect(look.dimmerScale).toBeLessThanOrEqual(1);
          expect(Number.isFinite(look.hue)).toBe(true);
        }
      }
    }
    expect(lookAt("eclat", 4, 0).hue).toBe(200);
    expect(lookAt("onde", 4, 0).hue).toBe(200);
  });

  test("les signatures temporelles des motifs sont distinctes", () => {
    const patterns: SoloAmbientPattern[] = ["pouls", "respiration", "eclat", "onde"];
    const signatures = new Map(patterns.map((pattern) => [pattern, signature(pattern)]));
    for (let left = 0; left < patterns.length; left += 1) {
      for (let right = left + 1; right < patterns.length; right += 1) {
        const a = signatures.get(patterns[left]!)!;
        const b = signatures.get(patterns[right]!)!;
        const maxDiff = Math.max(...a.map((value, index) => Math.abs(value - b[index]!)));
        expect(maxDiff).toBeGreaterThan(0.05);
      }
    }
  });

  test("le résultat est déterministe", () => {
    expect(lookAt("eclat", 6, 0.25)).toEqual(lookAt("eclat", 6, 0.25));
    expect(lookAt("onde", 20, 0.75)).toEqual(lookAt("onde", 20, 0.75));
  });
});

describe("motif eclat", () => {
  test("frappe au début du temps pair, puis retombe dans le temps", () => {
    const debut = lookAt("eclat", 4, 0);
    const milieu = lookAt("eclat", 4, 0.5);
    const fin = lookAt("eclat", 4, 0.75);

    expect(debut.dimmerScale).toBeCloseTo(1, 6);
    expect(milieu.dimmerScale).toBeLessThan(debut.dimmerScale);
    expect(fin.dimmerScale).toBeLessThan(milieu.dimmerScale);
    expect(debut.lightnessDelta).toBeGreaterThan(fin.lightnessDelta);
  });

  test("les temps impairs répondent en syncope, plus faiblement", () => {
    const pair = lookAt("eclat", 4, 0);
    const impair = lookAt("eclat", 5, 0);

    expect(impair.dimmerScale).toBeLessThan(pair.dimmerScale);
    expect(impair.dimmerScale).toBeGreaterThan(0.6);
    expect(impair.lightnessDelta).toBeLessThan(pair.lightnessDelta);
  });
});

describe("motif onde", () => {
  test("marée lente : pleine au départ, au creux à mi-période", () => {
    const depart = lookAt("onde", 0, 0);
    const milieu = lookAt("onde", 16, 0);
    const retour = lookAt("onde", 32, 0);

    expect(depart.dimmerScale).toBeCloseTo(1, 6);
    expect(milieu.dimmerScale).toBeLessThan(depart.dimmerScale - 0.2);
    expect(retour.dimmerScale).toBeCloseTo(depart.dimmerScale, 6);
  });

  test("aucune frappe par temps : le niveau bouge peu dans un temps", () => {
    const debut = lookAt("onde", 8, 0).dimmerScale;
    const milieu = lookAt("onde", 8, 0.5).dimmerScale;
    const eclatDebut = lookAt("eclat", 8, 0).dimmerScale;
    const eclatMilieu = lookAt("eclat", 8, 0.5).dimmerScale;

    expect(Math.abs(debut - milieu)).toBeLessThan(0.02);
    expect(Math.abs(eclatDebut - eclatMilieu)).toBeGreaterThan(0.2);
  });
});

describe("lookbooks solo par rôle", () => {
  test("montée, refrain et drop tirent trois motifs, nouveaux compris", () => {
    const drawn = (role: SceneRole): Set<string> => {
      const names = new Set<string>();
      for (let cueIndex = 0; cueIndex < 24; cueIndex += 1) {
        for (let phraseIndex = 0; phraseIndex < 8; phraseIndex += 1) {
          names.add(soloLookNameForRole({ role, seed: 7, cueIndex, phraseIndex }));
        }
      }
      return names;
    };

    expect(drawn("montee")).toEqual(new Set(["pouls", "derive", "eclat"]));
    expect(drawn("refrain")).toEqual(new Set(["bascule", "pouls", "onde"]));
    expect(drawn("drop")).toEqual(new Set(["bascule", "pouls", "eclat"]));
    expect(drawn("couplet").has("onde")).toBe(true);
  });

  test("l'intro solo est inchangée", () => {
    const names = new Set<string>();
    for (let cueIndex = 0; cueIndex < 24; cueIndex += 1) {
      for (let phraseIndex = 0; phraseIndex < 8; phraseIndex += 1) {
        names.add(soloLookNameForRole({ role: "intro", seed: 7, cueIndex, phraseIndex }));
      }
    }
    expect(names).toEqual(new Set(["respiration", "derive", "pose"]));
  });
});

describe("les autres shows sont inchangés", () => {
  test("le vocabulaire multi-appareils n'a pas bougé", () => {
    expect(LOOK_NAMES).toEqual([
      "nappe",
      "roue",
      "chenillard",
      "respiration",
      "poursuite",
      "coupe",
      "mono",
    ]);
    expect(ROLE_LOOKBOOKS).toEqual({
      intro: ["nappe", "respiration", "mono"],
      couplet: ["nappe", "roue", "chenillard", "poursuite"],
      montee: ["roue", "poursuite", "chenillard"],
      refrain: ["coupe", "chenillard", "poursuite", "roue"],
      drop: ["coupe", "roue", "chenillard"],
      finale: ["respiration", "mono", "nappe"],
    });
    expect(AMBIENT_PATTERNS).toEqual(["palette", "roule", "chenillard", "respiration"]);
  });

  test("les motifs d'ambiance multi gardent leur rendu", () => {
    const base = frame({ beatIndex: 3, beatPhase: 0.25 });
    expect(ambientLook({ frame: base, positionRatio: 0.5, pattern: "palette" })).toEqual({
      hue: 200,
      saturation: 0.8,
      lightnessDelta: 0,
      dimmerScale: 1,
    });
    // À mi-chemin de sa phase, le chenillard central vaut le milieu de sa course.
    expect(ambientLook({ frame: base, positionRatio: 0.5, pattern: "chenillard" }).dimmerScale)
      .toBeCloseTo(0.675, 6);
  });
});

describe("garde-fous de la timeline monolight", () => {
  const normal = measureMonolight({ seed: 7 });

  test("intro basse, drop haut, blanc et alignement tenus", () => {
    const byName = new Map(normal.sections.map((section) => [section.name, section]));
    // Seuil relevé en intégration : l'axe présence relève l'intro de 7 % à
    // 13 % environ, le ratio drop/intro ci-dessous reste le vrai garde-fou.
    expect(byName.get("intro")!.dimmer.mean).toBeLessThan(0.16);
    expect(byName.get("drop")!.dimmer.mean).toBeGreaterThan(
      byName.get("intro")!.dimmer.mean * 3,
    );
    expect(normal.whiteShare).toBeGreaterThan(0.05);
    expect(normal.whiteShare).toBeLessThan(0.2);
    expect(normal.alignment.onBeatShare).toBeGreaterThan(0.75);
  });
});
