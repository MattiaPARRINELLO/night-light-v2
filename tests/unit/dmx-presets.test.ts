/**
 * Tests des effets manuels DMX (issue #152).
 *
 * Le module est pur : chaque test construit un patch minimal et lit l'univers
 * attendu sans matériel. Les presets sont une photo de valeurs, pas un rendu :
 * on vérifie donc surtout les adresses, les bornes min/max et l'inversion.
 */

import { describe, expect, test } from "bun:test";

import { AppDmx } from "../../src/browser/app-dmx";
import { angularDeltaDeg, dmxToDegrees16 } from "../../src/core/dmx/aim";
import type { FrameState } from "../../src/core/families/types";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { setDmxPersistSink } from "../../src/core/dmx/persist";
import {
  ACTIVE_PRESET_STORAGE_KEY,
  PRESETS_STORAGE_KEY,
  createPreset,
  loadActivePreset,
  loadPresets,
  overlayPreset,
  presetUniverse,
  saveActivePreset,
  savePresets,
  validatePreset,
  type ActivePreset,
  type Preset,
  type PresetBlendMode,
} from "../../src/core/dmx/presets";
import type { ChannelSlot, Fixture, FixtureCategory, Patch } from "../../src/core/dmx/types";
import { TUNING } from "../../src/core/dmx/tuning";
import type { Palette } from "../../src/core/show";
import { DEFAULT_SETTINGS, type RenderSettings } from "../../src/types";

function placement(): Fixture["placement"] {
  return {
    position: { x: 0, y: 3, z: 0 },
    orientation: {
      panZeroDeg: 0,
      tiltZeroDeg: 0,
      panRangeDeg: 360,
      tiltRangeDeg: 180,
    },
    invert: { pan: false, tilt: false },
  };
}

function fixture(
  id: string,
  category: FixtureCategory,
  channels: ChannelSlot[],
): Fixture {
  return { id, name: id, category, channels, placement: placement() };
}

function patchWith(...fixtures: Fixture[]): Patch {
  return { ...createEmptyPatch(), fixtures };
}

function preset(targets: Preset["targets"], hold = false): Preset {
  return { id: "effet", name: "Effet", targets, hold };
}

describe("presetUniverse", () => {
  test("écrit les valeurs sur les bonnes adresses", () => {
    const univers = presetUniverse(
      preset([{ fixtureId: "a", values: { dimmer: 200, rouge: 10 } }]),
      patchWith(
        fixture("a", "wash-fixe", [
          { address: 1, fn: "rouge" },
          { address: 4, fn: "dimmer" },
        ]),
      ),
    );

    expect(univers[0]).toBe(10);
    expect(univers[3]).toBe(200);
    expect(univers[1]).toBe(0);
  });

  test("respecte min, max et invert du canal", () => {
    const univers = presetUniverse(
      preset([
        {
          fixtureId: "a",
          values: { dimmer: 255, rouge: 0 },
        },
      ]),
      patchWith(
        fixture("a", "wash-fixe", [
          { address: 1, fn: "dimmer", min: 100, max: 200 },
          { address: 2, fn: "rouge", invert: true },
        ]),
      ),
    );

    expect(univers[0]).toBe(200);
    expect(univers[1]).toBe(255);
  });

  test("une cible de catégorie touche tous les appareils de la catégorie", () => {
    const univers = presetUniverse(
      preset([{ category: "lyre", values: { dimmer: 255 } }]),
      patchWith(
        fixture("a", "lyre", [{ address: 1, fn: "dimmer" }]),
        fixture("b", "lyre", [{ address: 2, fn: "dimmer" }]),
        fixture("c", "wash-fixe", [{ address: 3, fn: "dimmer" }]),
      ),
    );

    expect(univers[0]).toBe(255);
    expect(univers[1]).toBe(255);
    expect(univers[2]).toBe(0);
  });

  test("un fixtureId inconnu est ignoré sans lever", () => {
    expect(() =>
      presetUniverse(
        preset([{ fixtureId: "disparu", values: { dimmer: 255 } }]),
        patchWith(fixture("a", "wash-fixe", [{ address: 1, fn: "dimmer" }])),
      ),
    ).not.toThrow();

    const univers = presetUniverse(
      preset([{ fixtureId: "disparu", values: { dimmer: 255 } }]),
      patchWith(fixture("a", "wash-fixe", [{ address: 1, fn: "dimmer" }])),
    );
    expect(univers.every((value) => value === 0)).toBe(true);
  });

  test("les appareils non visés restent à zéro", () => {
    const univers = presetUniverse(
      preset([{ fixtureId: "a", values: { dimmer: 255 } }]),
      patchWith(
        fixture("a", "wash-fixe", [{ address: 1, fn: "dimmer" }]),
        fixture("b", "wash-fixe", [{ address: 2, fn: "dimmer" }]),
      ),
    );

    expect(univers[1]).toBe(0);
  });
});

describe("overlayPreset", () => {
  test("superpose les cibles sans éteindre les canaux voisins", () => {
    const base = Uint8Array.from([10, 20, 30]);
    const univers = overlayPreset(
      base,
      preset([{ fixtureId: "a", values: { dimmer: 200 } }]),
      patchWith(fixture("a", "wash-fixe", [{ address: 1, fn: "dimmer" }])),
    );

    expect([...univers]).toEqual([200, 20, 30]);
    expect([...base]).toEqual([10, 20, 30]);
  });

  test("une cible réservée n'écrit jamais sur un canal réservé", () => {
    const base = Uint8Array.from([10, 20, 30]);
    const univers = overlayPreset(
      base,
      preset([
        {
          fixtureId: "a",
          values: { dimmer: 150, reserve: 200 },
        },
      ]),
      patchWith(
        fixture("a", "wash-fixe", [
          { address: 1, fn: "dimmer" },
          { address: 2, fn: "reserve" },
        ]),
      ),
    );

    expect([...univers]).toEqual([150, 20, 30]);
  });

  test("le mode add ajoute et borne à 255", () => {
    const target = fixture("a", "wash-fixe", [{ address: 1, fn: "dimmer" }]);
    const patch = patchWith(target);

    const ajout = overlayPreset(
      Uint8Array.from([100, 40]),
      { ...preset([{ fixtureId: "a", values: { dimmer: 100 } }]), mode: "add" },
      patch,
    );
    expect([...ajout]).toEqual([200, 40]);

    const sature = overlayPreset(
      Uint8Array.from([200]),
      { ...preset([{ fixtureId: "a", values: { dimmer: 100 } }]), mode: "add" },
      patch,
    );
    expect(sature[0]).toBe(255);
  });

  test("le mode multiply atténue la valeur courante", () => {
    const patch = patchWith(fixture("a", "wash-fixe", [{ address: 1, fn: "dimmer" }]));

    const attenue = overlayPreset(
      Uint8Array.from([200]),
      { ...preset([{ fixtureId: "a", values: { dimmer: 128 } }]), mode: "multiply" },
      patch,
    );
    expect(attenue[0]).toBe(100);

    // Un facteur 0 eteint le canal visé, mais seulement lui.
    const eteint = overlayPreset(
      Uint8Array.from([200, 90]),
      { ...preset([{ fixtureId: "a", values: { dimmer: 0 } }]), mode: "multiply" },
      patch,
    );
    expect([...eteint]).toEqual([0, 90]);
  });

  test("le mode de la cible l'emporte sur celui du preset", () => {
    const patch = patchWith(
      fixture("a", "wash-fixe", [{ address: 1, fn: "dimmer" }]),
      fixture("b", "wash-fixe", [{ address: 2, fn: "dimmer" }]),
    );
    const univers = overlayPreset(
      Uint8Array.from([100, 100]),
      {
        ...preset([
          { fixtureId: "a", values: { dimmer: 200 } },
          { fixtureId: "b", values: { dimmer: 100 }, mode: "add" },
        ]),
        mode: "replace",
      },
      patch,
    );

    expect([...univers]).toEqual([200, 200]);
  });

  test("une option de mode impose le même traitement à toutes les cibles", () => {
    const patch = patchWith(
      fixture("a", "wash-fixe", [{ address: 1, fn: "dimmer" }]),
      fixture("b", "wash-fixe", [{ address: 2, fn: "dimmer" }]),
    );
    const univers = overlayPreset(
      Uint8Array.from([100, 100]),
      {
        ...preset([
          { fixtureId: "a", values: { dimmer: 100 } },
          { fixtureId: "b", values: { dimmer: 100 }, mode: "replace" },
        ]),
        mode: "replace",
      },
      patch,
      { mode: "add" },
    );

    expect([...univers]).toEqual([200, 200]);
  });

  test("amount dose l'application et zéro laisse l'univers intact", () => {
    const patch = patchWith(fixture("a", "wash-fixe", [{ address: 1, fn: "dimmer" }]));
    const zero = overlayPreset(
      Uint8Array.from([80]),
      preset([{ fixtureId: "a", values: { dimmer: 240 } }]),
      patch,
      { amount: 0 },
    );
    expect(zero[0]).toBe(80);

    const moitie = overlayPreset(
      Uint8Array.from([80]),
      preset([{ fixtureId: "a", values: { dimmer: 240 } }]),
      patch,
      { amount: 0.5 },
    );
    expect(moitie[0]).toBe(160);
  });

  test("respecte min, max et invert du canal en superposition", () => {
    const univers = overlayPreset(
      Uint8Array.from([10, 10]),
      preset([
        { fixtureId: "a", values: { dimmer: 255, rouge: 0 } },
      ]),
      patchWith(
        fixture("a", "wash-fixe", [
          { address: 1, fn: "dimmer", min: 100, max: 200 },
          { address: 2, fn: "rouge", invert: true },
        ]),
      ),
    );

    expect([...univers]).toEqual([200, 255]);
  });

  test("une cible inconnue laisse l'univers du directeur inchangé", () => {
    const univers = overlayPreset(
      Uint8Array.from([10, 20]),
      preset([{ fixtureId: "disparu", values: { dimmer: 255 } }]),
      patchWith(fixture("a", "wash-fixe", [{ address: 1, fn: "dimmer" }])),
    );

    expect([...univers]).toEqual([10, 20]);
  });

  test("presetUniverse reste la superposition d'un univers noir", () => {
    const p = preset([{ fixtureId: "a", values: { dimmer: 200 } }]);
    const patch = patchWith(fixture("a", "wash-fixe", [{ address: 1, fn: "dimmer" }]));

    expect([...presetUniverse(p, patch)]).toEqual([...overlayPreset(new Uint8Array(512), p, patch)]);
  });
});

describe("validatePreset", () => {
  test("accepte un preset complet", () => {
    expect(
      validatePreset(preset([{ category: "strobe", values: { dimmer: 255 } }])),
    ).toEqual([]);
  });

  test("refuse un identifiant ou un nom vide", () => {
    const errors = validatePreset({
      ...preset([{ category: "strobe", values: { dimmer: 1 } }]),
      id: "",
      name: "",
    });

    expect(errors).toContain("id : chaîne non vide attendue");
    expect(errors).toContain("name : chaîne non vide attendue");
  });

  test("refuse un preset sans cible", () => {
    expect(validatePreset(preset([]))).toContain("targets : au moins une cible attendue");
  });

  test("refuse une cible sans appareil ni catégorie", () => {
    const errors = validatePreset(preset([{ values: { dimmer: 1 } }]));
    expect(errors).toContain("cible 1 : fixtureId ou category attendu");
  });

  test("refuse une cible sans fonction", () => {
    const errors = validatePreset(preset([{ fixtureId: "a", values: {} }]));
    expect(errors).toContain("cible 1 : au moins une fonction attendue");
  });

  test("refuse une valeur hors 0..255 ou non entière", () => {
    const errors = validatePreset(
      preset([{ fixtureId: "a", values: { dimmer: 256, strobe: 1.5 } }]),
    );

    expect(errors).toContain("cible 1, dimmer : entier entre 0 et 255 attendu");
    expect(errors).toContain("cible 1, strobe : entier entre 0 et 255 attendu");
  });

  test("refuse un mode de fusion inconnu", () => {
    const errors = validatePreset({
      ...preset([{ fixtureId: "a", values: { dimmer: 1 } }]),
      mode: "overlay" as PresetBlendMode,
    });

    expect(errors).toContain("mode : replace, add ou multiply attendu");
  });

  test("refuse un mode de cible inconnu", () => {
    const errors = validatePreset(
      preset([{ fixtureId: "a", values: { dimmer: 1 }, mode: "max" as PresetBlendMode }]),
    );

    expect(errors).toContain("cible 1 : mode replace, add ou multiply attendu");
  });
});

describe("createPreset", () => {
  test("part en mode ponctuel", () => {
    expect(createPreset("effet", "Effet", [])).toEqual({
      id: "effet",
      name: "Effet",
      targets: [],
      hold: false,
    });
  });
});

describe("AppDmx et effet manuel", () => {
  test("un preset hold reste actif jusqu'à sa libération", () => {
    const scene = manualScene(preset([{ fixtureId: "a", values: { dimmer: 255 } }], true));

    scene.advance(0);
    scene.advance(250);
    expect(scene.lastFrame()[0]).toBe(255);

    scene.advance(10_000);
    expect(scene.lastFrame()[0]).toBe(255);

    scene.release();
    // Le premier calcul après la libération ouvre le fondu, encore plein.
    scene.advance(10_050);
    expect(scene.lastFrame()[0]).toBe(255);
    scene.advance(10_250);
    const pendant = scene.lastFrame()[0] ?? 0;
    expect(pendant).toBeLessThan(255);
    expect(pendant).toBeGreaterThan(0);

    scene.advance(10_500);
    expect(scene.lastFrame()[0]).not.toBe(255);
  });

  test("un preset non hold se libère après le délai", () => {
    const scene = manualScene(preset([{ fixtureId: "a", values: { dimmer: 255 } }]));

    scene.advance(0);
    scene.advance(250);
    expect(scene.lastFrame()[0]).toBe(255);

    scene.advance(3_900);
    expect(scene.lastFrame()[0]).toBe(255);

    scene.advance(4_200);
    expect(scene.lastFrame()[0]).toBe(255);

    scene.advance(4_400);
    const pendant = scene.lastFrame()[0] ?? 0;
    expect(pendant).toBeLessThan(255);
    expect(pendant).toBeGreaterThan(0);

    scene.advance(4_700);
    expect(scene.lastFrame()[0]).not.toBe(255);
  });

  test("un nouveau déclenchement remplace l'ancien, même en hold", () => {
    const first = preset([{ fixtureId: "a", values: { dimmer: 255 } }], true);
    first.id = "premier";
    const second = preset([{ fixtureId: "a", values: { dimmer: 10 } }], true);
    second.id = "second";
    const scene = manualScene(first, [first, second]);

    scene.advance(0);
    scene.advance(250);
    expect(scene.lastFrame()[0]).toBe(255);

    scene.retrigger(second);
    scene.advance(300);
    scene.advance(550);
    expect(scene.lastFrame()[0]).toBe(10);
  });

  test("un effet manuel ne coupe pas les appareils qu'il ne vise pas", () => {
    const patch = patchWith(
      fixture("a", "wash-fixe", [{ address: 1, fn: "dimmer" }]),
      fixture("b", "wash-fixe", [{ address: 2, fn: "dimmer" }]),
    );
    const effet = preset([{ fixtureId: "a", values: { dimmer: 255 } }], true);
    const scene = manualScene(effet, [effet], {}, patch);

    // Sans effet, on capture la salle telle que le directeur la veut.
    scene.release();
    scene.advance(0);
    scene.advance(250);
    const reference = scene.lastFrame();

    scene.retrigger(effet);
    scene.advance(300);
    scene.advance(550);
    const avecEffet = scene.lastFrame();

    expect(avecEffet[0]).toBe(255);
    expect(avecEffet[1]).toBe(reference[1] ?? 0);
  });

  test("l'effet entre en fondu au lieu de claquer", () => {
    const scene = manualScene(preset([{ fixtureId: "a", values: { dimmer: 255 } }], true));

    scene.advance(0);
    scene.advance(125);
    const milieu = scene.lastFrame()[0] ?? 0;
    scene.advance(250);
    const plein = scene.lastFrame()[0] ?? 0;

    expect(milieu).toBeGreaterThan(0);
    expect(milieu).toBeLessThan(plein);
    expect(plein).toBe(255);
  });

  test("un saut de pan respecte la vitesse maximale du moteur", () => {
    const lyrePatch = patchWith(
      fixture("a", "lyre", [
        { address: 1, fn: "pan" },
        { address: 2, fn: "tilt" },
        { address: 3, fn: "dimmer" },
      ]),
    );
    const scene = manualScene(
      preset([{ fixtureId: "a", values: { pan: 255 } }], true),
      undefined,
      {},
      lyrePatch,
    );

    scene.release();
    scene.advance(0);
    scene.advance(50);
    const depart = scene.lastFrame()[0] ?? 0;

    scene.retrigger(preset([{ fixtureId: "a", values: { pan: 255 } }], true));
    // Le déclenchement démarre à zéro d'application : le premier mouvement
    // mesurable arrive à l'image suivante.
    scene.advance(100);
    scene.advance(125);
    const premier = scene.lastFrame()[0] ?? 0;
    scene.advance(150);
    const second = scene.lastFrame()[0] ?? 0;

    // 180°/s sur 360° de course valent environ 3 unités DMX en 25 ms. Le saut
    // vers 255 ne doit pas traverser la salle en une image, et le moteur suit
    // le chemin court : le premier pas peut donc descendre au lieu de monter.
    const pasMax = Math.ceil((TUNING.panMaxSpeedDegPerSec * 0.025 * 255) / 360);
    expect(premier).not.toBe(depart);
    expect(Math.abs(premier - depart)).toBeLessThanOrEqual(pasMax);
    expect(Math.abs(second - premier)).toBeLessThanOrEqual(pasMax);
  });

  test("un saut d'axe 16 bits respecte aussi la vitesse maximale", () => {
    const lyre = fixture("a", "lyre", [
      { address: 1, fn: "pan" },
      { address: 2, fn: "pan-fin" },
      { address: 3, fn: "tilt" },
      { address: 4, fn: "tilt-fin" },
      { address: 5, fn: "dimmer" },
    ]);
    const target = preset([
      { fixtureId: "a", values: { pan: 255, "pan-fin": 255 } },
    ], true);
    const scene = manualScene(target, undefined, {}, patchWith(lyre));

    // Position de repos du directeur, puis saut vers le preset.
    scene.release();
    scene.advance(0);
    const depart = dmxToDegrees16(scene.lastFrame()[0] ?? 0, scene.lastFrame()[1] ?? 0, 0, 360, false);

    scene.retrigger(target);
    scene.advance(25);
    const premier = dmxToDegrees16(scene.lastFrame()[0] ?? 0, scene.lastFrame()[1] ?? 0, 0, 360, false);

    // Le lissage 16 bits passe par les degrés : la borne de vitesse s'applique
    // au couple entier, pas à chaque octet séparément.
    const pasMax = TUNING.panMaxSpeedDegPerSec * 0.025;
    expect(Math.abs(angularDeltaDeg(depart, premier))).toBeLessThanOrEqual(pasMax + 1e-3);
  });

  test("le lissage d'un axe 16 bits garde le canal fin au lieu de le ramener à zéro", () => {
    const lyre = fixture("a", "lyre", [
      { address: 1, fn: "pan" },
      { address: 2, fn: "pan-fin" },
      { address: 3, fn: "tilt" },
      { address: 4, fn: "tilt-fin" },
      { address: 5, fn: "dimmer" },
    ]);
    const scene = manualScene(
      preset([
        {
          fixtureId: "a",
          values: { pan: 100, "pan-fin": 128, tilt: 90, "tilt-fin": 64 },
        },
      ], true),
      undefined,
      {},
      patchWith(lyre),
    );

    // Laisser le moteur finir sa course : la vitesse maximale l'empêche de
    // rejoindre la cible en quelques images, mais il doit y arriver sans perdre
    // le canal fin.
    for (let at = 0; at <= 4000; at += 25) scene.advance(at);

    // Lisser les degrés puis encoder le couple laisse les octets intacts :
    // lisser le canal fin comme un angle le ramènerait vers 0.
    expect(scene.lastFrame()[0]).toBe(100);
    expect(scene.lastFrame()[1]).toBe(128);
    expect(scene.lastFrame()[2]).toBe(90);
    expect(scene.lastFrame()[3]).toBe(64);
  });

  test("un preset conserve la position maximale de la course de pan", () => {
    const lyre = fixture("a", "lyre", [
      { address: 1, fn: "pan" },
      { address: 2, fn: "pan-fin" },
      { address: 3, fn: "tilt" },
      { address: 4, fn: "tilt-fin" },
      { address: 5, fn: "dimmer" },
    ]);
    const scene = manualScene(
      preset([{ fixtureId: "a", values: { pan: 255, "pan-fin": 255 } }], true),
      undefined,
      {},
      patchWith(lyre),
    );

    // Le maximum demandé en 16 bits ne doit pas être replié dans un tour.
    for (let at = 0; at <= 4000; at += 25) scene.advance(at);

    expect(scene.lastFrame()[0]).toBe(255);
    expect(scene.lastFrame()[1]).toBe(255);
  });

  test("un preset pendant un blackout est ignoré (ambiance conservée)", () => {
    const scene = manualScene(
      preset([{ fixtureId: "a", values: { dimmer: 255 } }], true),
      undefined,
      { blackout: true },
    );

    scene.advance(0);
    // Le preset demande 255, mais le blackout garde l'ambiance (115).
    expect(scene.lastFrame()[0]).toBe(115);
  });

  test("un preset inconnu ne lève pas et laisse le directeur décider", () => {
    const scene = manualScene(preset([{ fixtureId: "a", values: { dimmer: 255 } }], true));
    scene.retrigger({ id: "disparu", name: "Disparu", targets: [], hold: true });

    expect(() => scene.advance(0)).not.toThrow();
    expect(scene.lastFrame()).toHaveLength(512);
  });
});

describe("persistance des presets", () => {
  test("sauvegarde puis recharge la liste", () => {
    withMemoryStorage((storage) => {
      const list = [preset([{ category: "lyre", values: { dimmer: 128 } }], true)];
      savePresets(list);

      expect(storage.getItem(PRESETS_STORAGE_KEY)).not.toBeNull();
      expect(loadPresets()).toEqual(list);
    });
  });

  test("les écritures partent aussi vers l'émetteur durable", () => {
    withMemoryStorage(() => {
      const seen: Array<[string, unknown]> = [];
      setDmxPersistSink((part, value) => seen.push([part, value]));
      const list = [preset([{ category: "lyre", values: { dimmer: 128 } }], true)];
      try {
        savePresets(list);
        saveActivePreset({ id: list[0]!.id, serial: 1, at: 10 });
        saveActivePreset(null);
      } finally {
        setDmxPersistSink(null);
      }

      // Le preset actif reste local : seul le catalogue part au serveur.
      expect(seen.map(([part]) => part)).toEqual(["presets"]);
      expect(seen[0]?.[1]).toEqual(list);
    });
  });

  test("un stockage corrompu donne une liste vide", () => {
    withMemoryStorage((storage) => {
      storage.setItem(PRESETS_STORAGE_KEY, "{ pas du json");
      expect(loadPresets()).toEqual([]);
    });
  });

  test("sauvegarde puis recharge les modes de fusion", () => {
    withMemoryStorage(() => {
      const list: Preset[] = [
        {
          ...preset([{ fixtureId: "a", values: { dimmer: 128 }, mode: "multiply" }], true),
          mode: "add",
        },
      ];
      savePresets(list);

      expect(loadPresets()).toEqual(list);
    });
  });

  test("migre un ancien preset sans hold ni mode", () => {
    withMemoryStorage((storage) => {
      storage.setItem(
        PRESETS_STORAGE_KEY,
        JSON.stringify([
          { id: "ancien", name: "Ancien", targets: [{ category: "lyre", values: { dimmer: 90 } }] },
        ]),
      );

      expect(loadPresets()).toEqual([
        {
          id: "ancien",
          name: "Ancien",
          targets: [{ category: "lyre", values: { dimmer: 90 } }],
          hold: false,
        },
      ]);
    });
  });

  test("un mode inconnu retombe sur replace sans jeter le preset", () => {
    withMemoryStorage((storage) => {
      storage.setItem(
        PRESETS_STORAGE_KEY,
        JSON.stringify([
          {
            id: "effet",
            name: "Effet",
            hold: true,
            mode: "max",
            targets: [{ category: "lyre", values: { dimmer: 90 }, mode: "overlay" }],
          },
        ]),
      );

      const [preset] = loadPresets();
      expect(preset?.mode).toBeUndefined();
      expect(preset?.targets[0]?.mode).toBeUndefined();
    });
  });

  test("ignore les valeurs de canal invalides à la relecture", () => {
    withMemoryStorage((storage) => {
      storage.setItem(
        PRESETS_STORAGE_KEY,
        JSON.stringify([
          {
            id: "effet",
            name: "Effet",
            hold: true,
            targets: [
              { category: "lyre", values: { dimmer: 90, strobe: 300, rouge: "vif" } },
            ],
          },
        ]),
      );

      expect(loadPresets()[0]?.targets[0]?.values).toEqual({ dimmer: 90 });
    });
  });

  test("ignore les entrées abîmées sans perdre les autres", () => {
    withMemoryStorage((storage) => {
      storage.setItem(
        PRESETS_STORAGE_KEY,
        JSON.stringify([{ id: "", name: "cassé" }, preset([{ category: "lyre", values: { dimmer: 1 } }])]),
      );

      expect(loadPresets()).toHaveLength(1);
    });
  });

  test("sauvegarde puis recharge le preset actif", () => {
    withMemoryStorage((storage) => {
      const active: ActivePreset = { id: "effet", serial: 3, at: 1700 };
      saveActivePreset(active);

      expect(storage.getItem(ACTIVE_PRESET_STORAGE_KEY)).toBe(JSON.stringify(active));
      expect(loadActivePreset()).toEqual(active);
    });
  });

  test("un preset actif nul efface l'entrée partagée", () => {
    withMemoryStorage((storage) => {
      saveActivePreset({ id: "effet", serial: 1, at: 1 });
      saveActivePreset(null);

      expect(storage.getItem(ACTIVE_PRESET_STORAGE_KEY)).toBeNull();
      expect(loadActivePreset()).toBeNull();
    });
  });

  test("une entrée active abîmée donne null", () => {
    withMemoryStorage((storage) => {
      const corrompues = [
        "{ pas du json",
        "[]",
        '{"id":""}',
        '{"id":"a","serial":"1","at":0}',
        '{"id":"a","serial":1,"at":null}',
      ];

      for (const raw of corrompues) {
        storage.setItem(ACTIVE_PRESET_STORAGE_KEY, raw);
        expect(loadActivePreset()).toBeNull();
      }
    });
  });

  test("sans stockage accessible, le preset actif reste silencieux", () => {
    withBlockedStorage(() => {
      expect(() => saveActivePreset({ id: "effet", serial: 1, at: 0 })).not.toThrow();
      expect(loadActivePreset()).toBeNull();
    });
  });
});

function palette(): Palette {
  return { name: "test", hue: 200, accent: 20, spread: 40, saturation: 0.8, lightness: 0.6 };
}

function frame(): FrameState {
  return {
    t: 10,
    width: 100,
    height: 100,
    dpr: 1,
    scene: {
      index: 0,
      start: 0,
      end: 20,
      family: "beams",
      variant: "tunnel",
      backdrop: "waves",
      palette: palette(),
      intensity: 0.8,
      fadeIn: 1,
      fadeOut: 1,
      mood: "pulse",
      role: "couplet",
      reason: "ouverture",
    },
    palette: palette(),
    energy: 0.8,
    bass: 0.8,
    mid: 0.5,
    high: 0.5,
    beat: 0.9,
    beatPhase: 0,
    beatIndex: 3,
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
    seed: 1,
    frame: 0,
  };
}

/**
 * AppDmx branché sur un faux patch, une horloge manuelle et un faux transport.
 * Le preset actif est une variable locale, comme le serait `localStorage`.
 */
function manualScene(
  first: Preset,
  presets: Preset[] = [first],
  settingOverrides: Partial<RenderSettings> = {},
  loadedPatch: Patch = patchWith(fixture("a", "wash-fixe", [{ address: 1, fn: "dimmer" }])),
) {
  let now = 0;
  let active: ActivePreset | null = { id: first.id, serial: 1, at: 0 };
  const sent: Uint8Array[] = [];
  let observer: ((image: FrameState) => void) | null = null;

  const app = new AppDmx(
    {
      setFrameObserver: (fn) => {
        observer = fn;
      },
    },
    {
      settings: () => ({ ...DEFAULT_SETTINGS, ...settingOverrides }),
      now: () => now,
      transport: {
        connect: () => {},
        send: (univers) => {
          sent.push(Uint8Array.from(univers));
        },
        close: () => {},
      },
      loadPatch: () => loadedPatch,
      loadPresets: () => presets,
      loadActivePreset: () => active,
      releaseActivePreset: () => {
        active = null;
      },
    },
  );
  app.start();

  return {
    advance(at: number): void {
      now = at;
      observer?.(frame());
    },
    release(): void {
      active = null;
    },
    retrigger(next: Preset): void {
      active = { id: next.id, serial: (active?.serial ?? 0) + 1, at: now };
      if (!presets.includes(next)) presets = [...presets, next];
    },
    lastFrame(): Uint8Array {
      return sent.at(-1) ?? new Uint8Array(512);
    },
  };
}

interface MemoryStorage extends Storage {
  readonly items: Map<string, string>;
}

function withMemoryStorage(run: (storage: MemoryStorage) => void): void {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const storage = memoryStorage();

  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  try {
    run(storage);
  } finally {
    if (previous === undefined) {
      Reflect.deleteProperty(globalThis, "localStorage");
    } else {
      Object.defineProperty(globalThis, "localStorage", previous);
    }
  }
}

/** Reproduit un navigateur où l'accès à `localStorage` lève. */
function withBlockedStorage(run: () => void): void {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() {
      throw new Error("stockage bloqué");
    },
  });
  try {
    run();
  } finally {
    if (previous === undefined) {
      Reflect.deleteProperty(globalThis, "localStorage");
    } else {
      Object.defineProperty(globalThis, "localStorage", previous);
    }
  }
}

function memoryStorage(): MemoryStorage {  const items = new Map<string, string>();
  return {
    items,
    get length(): number {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => {
      items.delete(key);
    },
    setItem: (key, value) => {
      items.set(key, value);
    },
  };
}
