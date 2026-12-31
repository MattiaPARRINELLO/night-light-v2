/**
 * Tests du socle DMX : validation, adresses et persistance.
 *
 * Ces tests fixent les règles de l'issue #142. Ils ne simulent aucun matériel :
 * le patch est de la donnée pure, la persistance est remplacée par un faux
 * `localStorage` pour rester déterministe en CI.
 */

import { afterEach, describe, expect, test } from "bun:test";

import {
  allocateAddress,
  createEmptyPatch,
  loadPatch,
  migratePatch,
  PATCH_STORAGE_KEY,
  PATCH_VERSION,
  parsePatch,
  savePatch,
  serializePatch,
  UNIVERSE_SIZE,
  universeExtent,
  validatePatch,
} from "../../src/core/dmx/patch";
import { setDmxPersistSink } from "../../src/core/dmx/persist";
import { defaultScreen } from "../../src/core/dmx/screen";
import type { AimZone, ChannelFunction, ChannelSlot, Fixture, FixtureCategory, Patch } from "../../src/core/dmx/types";
import { defaultZone } from "../../src/core/dmx/zone";

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

afterEach(() => {
  if (originalStorage === undefined) {
    Reflect.deleteProperty(globalThis, "localStorage");
  } else {
    Object.defineProperty(globalThis, "localStorage", originalStorage);
  }
});

function placement(): Fixture["placement"] {
  return {
    position: { x: 0, y: 3, z: 0 },
    orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 180, tiltRangeDeg: 90 },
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

/** Wash fixe minimal : un seul dimmer, donc valide pour sa catégorie. */
function wash(id: string, address: number): Fixture {
  return fixture(id, "wash-fixe", [{ address, fn: "dimmer" }]);
}

/** Lyre mobile minimale : pan, tilt et dimmer. */
function lyre(id: string, address: number): Fixture {
  return fixture(id, "lyre", [
    { address, fn: "pan" },
    { address: address + 1, fn: "tilt" },
    { address: address + 2, fn: "dimmer" },
  ]);
}

function patchWith(...fixtures: Fixture[]): Patch {
  return { ...createEmptyPatch(), fixtures };
}

function fakeStorage(initial: Record<string, string> = {}): Storage {
  const data = new Map(Object.entries(initial));
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.get(key) ?? null;
    },
    key(index: number) {
      return [...data.keys()][index] ?? null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, value);
    },
  };
}

function useStorage(storage: Storage): void {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: storage,
  });
}

/** Reproduit un navigateur où l'accès à `localStorage` lève. */
function blockStorage(): void {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() {
      throw new Error("stockage bloqué");
    },
  });
}

describe("createEmptyPatch", () => {
  test("produit un patch valide", () => {
    const patch = createEmptyPatch();

    expect(validatePatch(patch)).toEqual({ ok: true, patch });
    expect(patch.version).toBe(PATCH_VERSION);
    expect(patch.fixtures).toEqual([]);
    expect(patch.room.width).toBeGreaterThan(0);
    expect(patch.room.trussHeight).toBeLessThanOrEqual(patch.room.height);
    expect(patch.transport.protocol).toBe("open-dmx");
  });

  test("l'univers fait 512 canaux, adresses 1 à 512", () => {
    expect(UNIVERSE_SIZE).toBe(512);
    expect(allocateAddress(createEmptyPatch(), UNIVERSE_SIZE)).toBe(1);
    expect(allocateAddress(createEmptyPatch(), UNIVERSE_SIZE + 1)).toBeNull();
  });
});

describe("validatePatch : zone visée", () => {
  /** Patch valide privé de sa zone, comme un export antérieur à l'issue #182. */
  function withoutZone(): Record<string, unknown> {
    const patch: Partial<Patch> = createEmptyPatch();
    delete patch.zone;
    return patch as Record<string, unknown>;
  }

  test("un patch sans zone reste valide et reçoit la zone par défaut", () => {
    const legacy = withoutZone();

    const result = validatePatch(legacy);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.patch.zone).toEqual(defaultZone(result.patch.room));
  });

  test("la zone par défaut suit la salle du patch ancien", () => {
    const legacy = withoutZone();
    delete legacy.screen;
    legacy.room = { width: 6, depth: 4, height: 1.2 };

    const result = validatePatch(legacy);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.patch.zone.area.radius).toBeCloseTo(1.2, 6);
    expect(result.patch.zone.height).toBeCloseTo(1.2, 6);
  });

  test("la validation ne modifie pas le patch reçu", () => {
    const legacy = withoutZone();

    validatePatch(legacy);

    expect("zone" in legacy).toBe(false);
  });

  test("refuse un rayon nul, négatif ou non fini", () => {
    for (const radius of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const patch = createEmptyPatch();
      patch.zone.area.radius = radius;

      expect(validatePatch(patch).ok).toBe(false);
    }
  });

  test("refuse un centre non fini", () => {
    const patch = createEmptyPatch();
    patch.zone.area.center.x = Number.NaN;

    const result = validatePatch(patch);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join(" ")).toContain("zone.area.center.x");
  });

  test("refuse une hauteur hors de la salle", () => {
    const basse = createEmptyPatch();
    basse.zone.height = 0.1;
    const haute = createEmptyPatch();
    haute.zone.height = haute.room.height + 0.1;

    expect(validatePatch(basse).ok).toBe(false);
    expect(validatePatch(haute).ok).toBe(false);
  });

  test("refuse une zone utile qui déborde de la salle", () => {
    const patch = createEmptyPatch();
    patch.zone.area.center.x = 4;

    const result = validatePatch(patch);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join(" ")).toContain("tenir dans la salle");
  });

  test("refuse une zone morte qui déborde de la salle", () => {
    const patch = createEmptyPatch();
    patch.zone.dead = { center: { x: 0, z: 3 }, radius: 2 };

    expect(validatePatch(patch).ok).toBe(false);
  });

  test("accepte une zone morte nulle ou absente", () => {
    const nulle = createEmptyPatch();
    nulle.zone.dead = null;
    const absente = createEmptyPatch();
    const zoneSansMorte: Partial<AimZone> = { ...absente.zone };
    delete zoneSansMorte.dead;
    absente.zone = zoneSansMorte as AimZone;

    expect(validatePatch(nulle).ok).toBe(true);
    const result = validatePatch(absente);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.patch.zone.dead).toBeNull();
  });

  test("accepte une zone valide et la conserve telle quelle", () => {
    const patch = createEmptyPatch();
    patch.zone = {
      area: { center: { x: 1, z: -1 }, radius: 2 },
      dead: { center: { x: 0, z: 0 }, radius: 0.5 },
      height: 1,
    };

    expect(validatePatch(patch)).toEqual({ ok: true, patch });
  });
});

describe("validatePatch : écran de projection", () => {
  /** Patch valide privé de son écran, comme un export antérieur à l'issue #161. */
  function withoutScreen(): Record<string, unknown> {
    const patch: Partial<Patch> = createEmptyPatch();
    delete patch.screen;
    return patch as Record<string, unknown>;
  }

  test("un patch sans écran reste valide et reçoit l'écran par défaut", () => {
    const legacy = withoutScreen();

    const result = validatePatch(legacy);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.patch.screen).toEqual(defaultScreen(result.patch.room));
  });

  test("l'écran par défaut suit la salle du patch ancien", () => {
    const legacy = withoutScreen();
    delete legacy.zone;
    legacy.room = { width: 10, depth: 8, height: 1.2, trussHeight: 1 };

    const result = validatePatch(legacy);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.patch.screen.center.y).toBeCloseTo(0.6, 6);
    expect(result.patch.screen.width).toBeLessThan(10);
  });

  test("refuse une largeur ou une hauteur nulle, négative ou non finie", () => {
    for (const dimension of ["width", "height"] as const) {
      for (const size of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
        const patch = createEmptyPatch();
        patch.screen[dimension] = size;

        expect(validatePatch(patch).ok).toBe(false);
      }
    }
  });

  test("refuse un centre ou une orientation non finis", () => {
    const patch = createEmptyPatch();
    patch.screen.center.y = Number.NaN;
    patch.screen.yawDeg = Number.POSITIVE_INFINITY;

    const result = validatePatch(patch);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    const message = result.errors.join(" ");
    expect(message).toContain("screen.center.y");
    expect(message).toContain("screen.yawDeg");
  });

  test("refuse un écran qui déborde de la salle", () => {
    const patch = createEmptyPatch();
    patch.screen.width = patch.room.width + 1;

    const result = validatePatch(patch);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join(" ")).toContain("tenir entièrement dans la salle");
  });

  test("accepte un écran déplacé et orienté qui tient dans la salle", () => {
    const patch = createEmptyPatch();
    patch.screen.center = { x: 1, y: 2, z: -2 };
    patch.screen.yawDeg = 15;

    expect(validatePatch(patch)).toEqual({ ok: true, patch });
  });
});

describe("validatePatch", () => {
  test("refuse deux canaux qui partagent une adresse", () => {
    const result = validatePatch(patchWith(wash("gauche", 1), wash("droite", 1)));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    const message = result.errors.join(" | ");
    expect(message).toContain("conflit d'adresse");
    expect(message).toContain('"gauche"');
    expect(message).toContain('"droite"');
    expect(message).toContain("(1)");
  });

  test("refuse un pan sur un wash fixe", () => {
    const moved = fixture("wash-mobile-par-erreur", "wash-fixe", [
      { address: 1, fn: "dimmer" },
      { address: 2, fn: "pan" },
    ]);

    const result = validatePatch(patchWith(moved));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join(" ")).toContain("pan");
  });

  test("refuse une lyre sans tilt", () => {
    const sansTilt = fixture("lyre-sans-tilt", "lyre", [
      { address: 10, fn: "pan" },
      { address: 11, fn: "dimmer" },
    ]);

    const result = validatePatch(patchWith(sansTilt));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join(" ")).toContain("tilt");
  });

  test("accepte une lyre complète", () => {
    expect(validatePatch(patchWith(lyre("lyre-1", 10))).ok).toBe(true);
  });

  test("un scanner exige pan et tilt comme une tête mobile", () => {
    const sansTilt = fixture("scanner-sans-tilt", "scanner", [
      { address: 10, fn: "pan" },
      { address: 11, fn: "dimmer" },
    ]);

    const result = validatePatch(patchWith(sansTilt));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join(" ")).toContain("scanner exige pan et tilt");
  });

  test("cumule les erreurs au lieu de s'arrêter à la première", () => {
    const broken = fixture("mauvais id", "inconnue" as FixtureCategory, [
      { address: 0, fn: "dimmer" },
    ]);

    const result = validatePatch({ ...patchWith(broken), version: 5 });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.length).toBeGreaterThanOrEqual(3);
  });

  test("refuse une couleur contrôlée par deux sources", () => {
    const mixte = fixture("mixte", "wash-fixe", [
      { address: 1, fn: "dimmer" },
      { address: 2, fn: "rouge" },
      { address: 3, fn: "couleur" },
    ]);
    mixte.colorWheel = [{ slot: 0, hue: 0 }];

    const result = validatePatch(patchWith(mixte));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join(" ")).toContain("roue");
  });

  test("accepte un canal blanc dédié à côté d'une roue", () => {
    const lyreBlanche = fixture("lyre-blanche", "lyre", [
      { address: 1, fn: "pan" },
      { address: 2, fn: "tilt" },
      { address: 3, fn: "dimmer" },
      { address: 4, fn: "couleur" },
      { address: 5, fn: "blanc" },
    ]);
    lyreBlanche.colorWheel = [{ slot: 0, hue: 0 }];

    expect(validatePatch(patchWith(lyreBlanche)).ok).toBe(true);
  });

  test("exige une roue avec un canal couleur et la valide", () => {
    const sansRoue = fixture("sans-roue", "wash-fixe", [
      { address: 1, fn: "dimmer" },
      { address: 2, fn: "couleur" },
    ]);
    const desordre = fixture("roue-desordre", "wash-fixe", [
      { address: 10, fn: "dimmer" },
      { address: 11, fn: "couleur" },
    ]);
    desordre.colorWheel = [
      { slot: 100, hue: 10 },
      { slot: 50, hue: 20 },
    ];

    expect(validatePatch(patchWith(sansRoue)).ok).toBe(false);
    expect(validatePatch(patchWith(desordre)).ok).toBe(false);
  });

  test("refuse min supérieur à max", () => {
    const inversee = fixture("inversee", "wash-fixe", [
      { address: 1, fn: "dimmer", min: 200, max: 10 },
    ]);

    const result = validatePatch(patchWith(inversee));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join(" ")).toContain("min");
  });

  test("refuse un protocole inconnu", () => {
    const patch = createEmptyPatch();
    const result = validatePatch({
      ...patch,
      transport: { protocol: "artnet", device: "" },
    });

    expect(result.ok).toBe(false);
  });

  test("accepte un canal réservé et le compte comme une adresse occupée", () => {
    const appareil = fixture("appareil", "wash-fixe", [
      { address: 1, fn: "dimmer" },
      { address: 6, fn: "reserve" },
      { address: 7, fn: "reserve" },
    ]);

    expect(validatePatch(patchWith(appareil)).ok).toBe(true);
    // Cinq places consécutives ne tiennent ni entre 1 et 6, ni entre 1 et 7.
    expect(allocateAddress(patchWith(appareil), 5)).toBe(8);
    expect(universeExtent(patchWith(appareil))).toBe(7);

    const concurrent = wash("concurrent", 7);
    const result = validatePatch(patchWith(appareil, concurrent));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join(" ")).toContain("conflit d'adresse");
  });

  test("un canal réservé ne bloque aucune règle de catégorie", () => {
    const fixe = fixture("fixe", "wash-fixe", [
      { address: 1, fn: "rouge" },
      { address: 2, fn: "reserve" },
    ]);

    expect(validatePatch(patchWith(fixe)).ok).toBe(true);
  });

  test("accepte les rôles ambiance et accent", () => {
    for (const role of ["ambiance", "accent"] as const) {
      const appareil = wash("a", 1);
      appareil.role = role;

      expect(validatePatch(patchWith(appareil)).ok).toBe(true);
    }
  });

  test("accepte un appareil sans rôle : ambiance par défaut", () => {
    expect(validatePatch(patchWith(wash("a", 1))).ok).toBe(true);
  });

  test("refuse un rôle inconnu", () => {
    const patch = patchWith(wash("a", 1));
    (patch.fixtures[0] as unknown as Record<string, unknown>).role = "strobe";

    const result = validatePatch(patch);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join(" ")).toContain("rôle");
  });
});

describe("allocateAddress", () => {
  test("évite les intervalles occupés", () => {
    const occupy = fixture("occupe", "wash-fixe", [
      { address: 1, fn: "dimmer" },
      { address: 2, fn: "dimmer" },
    ]);

    expect(allocateAddress(patchWith(occupy), 2)).toBe(3);
    expect(allocateAddress(patchWith(occupy), 1)).toBe(3);
  });

  test("renvoie la première adresse quand l'univers est vide", () => {
    expect(allocateAddress(createEmptyPatch(), 4)).toBe(1);
  });

  test("renvoie null quand il ne reste pas la place", () => {
    const debut = wash("debut", 1);

    expect(allocateAddress(patchWith(debut), 512)).toBeNull();
    expect(allocateAddress(createEmptyPatch(), 0)).toBeNull();
    expect(allocateAddress(createEmptyPatch(), 513)).toBeNull();
  });
});

/** Erreurs d'un patch invalide, jointes pour n'en vérifier qu'une partie. */
function errorsOf(value: unknown): string {
  const result = validatePatch(value);
  if (result.ok) throw new Error("patch valide inattendu");
  return result.errors.join(" | ");
}

describe("universeExtent", () => {
  test("suit le dernier canal du patch", () => {
    expect(universeExtent(patchWith(wash("a", 1), wash("b", 60)))).toBe(60);
  });

  test("prend le dernier canal, pas le premier", () => {
    expect(universeExtent(patchWith(wash("a", 400), wash("b", 12)))).toBe(400);
  });

  test("un patch vide garde une trame d'un slot", () => {
    expect(universeExtent(createEmptyPatch())).toBe(1);
  });

  test("plafonne à l'univers et ignore une adresse aberrante", () => {
    expect(universeExtent(patchWith(wash("a", UNIVERSE_SIZE + 50)))).toBe(UNIVERSE_SIZE);
  });
});

describe("validatePatch : structures défensives", () => {
  test("refuse une valeur qui n'est pas un objet", () => {
    expect(errorsOf(null)).toContain("objet");
    expect(errorsOf([])).toContain("objet");
    expect(errorsOf("patch")).toContain("objet");
  });

  test("cumule les erreurs de structure", () => {
    const errors = errorsOf({
      version: 2,
      room: { width: 0, depth: -1, height: Number.NaN },
      fixtures: "aucun",
      transport: { protocol: "artnet", device: 5 },
    });

    expect(errors).toContain("version");
    expect(errors).toContain("room.width");
    expect(errors).toContain("room.depth");
    expect(errors).toContain("room.height");
    expect(errors).toContain("fixtures");
    expect(errors).toContain("transport.protocol");
    expect(errors).toContain("transport.device");
  });

  test("signale un appareil mal formé sans s'arrêter", () => {
    const errors = errorsOf({
      ...createEmptyPatch(),
      fixtures: [
        42,
        { id: "MAJUSCULE", name: "", category: "inconnue", channels: "aucun" },
      ],
    });

    expect(errors).toContain("appareil #1");
    expect(errors).toContain("identifiant limité");
    expect(errors).toContain("nom non vide");
    expect(errors).toContain("catégorie inconnue");
    expect(errors).toContain("channels doit être un tableau");
    expect(errors).toContain("placement manquant");
  });

  test("refuse deux appareils de même identifiant", () => {
    expect(errorsOf(patchWith(wash("a", 1), wash("a", 2)))).toContain("déjà utilisé");
  });

  test("refuse plus de 64 appareils", () => {
    const fixtures = Array.from({ length: 65 }, (_, index) => wash(`f${index}`, index + 1));

    expect(errorsOf(patchWith(...fixtures))).toContain("64 appareils au plus");
  });

  test("refuse des canaux mal formés", () => {
    const errors = errorsOf(
      patchWith(
        fixture("brut", "wash-fixe", [
          null as unknown as ChannelSlot,
          {
            address: 0,
            fn: "inconnue" as ChannelFunction,
            min: 300,
            max: -1,
            invert: "oui" as unknown as boolean,
          },
        ]),
      ),
    );

    expect(errors).toContain("canal 1 : objet attendu");
    expect(errors).toContain("adresse entière");
    expect(errors).toContain("min doit être");
    expect(errors).toContain("max doit être");
    expect(errors).toContain("invert doit être");
    expect(errors).toContain("fonction inconnue");
  });

  test("refuse une roue de couleurs mal formée", () => {
    const roue = (colorWheel: unknown): string =>
      errorsOf(
        patchWith({
          ...fixture("roue", "wash-fixe", [
            { address: 1, fn: "dimmer" },
            { address: 2, fn: "couleur" },
          ]),
          colorWheel: colorWheel as Fixture["colorWheel"],
        }),
      );

    expect(roue("roue")).toContain("colorWheel doit être un tableau");
    expect(roue([])).toContain("au moins un cran");
    expect(roue([null])).toContain("objet attendu");
    expect(roue([{ slot: 300, hue: 0 }])).toContain("slot entier");
    expect(roue([{ slot: 5, hue: 0 }, { slot: 5, hue: 370 }])).toContain(
      "strictement croissants",
    );
    expect(roue([{ slot: 5, hue: 370 }])).toContain("hue entre 0 et 360");
    expect(roue([{ slot: 5, hue: 0, saturation: -0.1 }])).toContain(
      "saturation entre 0 et 1",
    );
    expect(roue([{ slot: 5, hue: 0, saturation: 1.2 }])).toContain(
      "saturation entre 0 et 1",
    );
  });

  test("refuse un placement incomplet", () => {
    const sansPlacement = fixture("sans-placement", "wash-fixe", [
      { address: 1, fn: "dimmer" },
    ]);
    delete (sansPlacement as Partial<Fixture>).placement;
    expect(errorsOf(patchWith(sansPlacement))).toContain("placement manquant");

    const position = errorsOf(
      patchWith({
        ...fixture("position", "wash-fixe", [{ address: 1, fn: "dimmer" }]),
        placement: {
          position: { x: "loin", y: 0, z: 0 },
          orientation: "droite",
          invert: "non",
        } as unknown as Fixture["placement"],
      }),
    );
    expect(position).toContain("placement.position.x");
    expect(position).toContain("placement.orientation doit être un objet");
    expect(position).toContain("placement.invert doit être un objet");

    const orientation = errorsOf(
      patchWith({
        ...fixture("orientation", "wash-fixe", [{ address: 1, fn: "dimmer" }]),
        placement: {
          position: { x: 0, y: 0, z: 0 },
          orientation: { panZeroDeg: "gauche", tiltZeroDeg: 0, panRangeDeg: 0, tiltRangeDeg: -1 },
          invert: { pan: "oui", tilt: false },
        } as unknown as Fixture["placement"],
      }),
    );
    expect(orientation).toContain("panZeroDeg");
    expect(orientation).toContain("panRangeDeg");
    expect(orientation).toContain("tiltRangeDeg");
    expect(orientation).toContain("invert.pan");
  });

  test("accepte un appareil sans master dimmer et refuse une roue sans canal couleur", () => {
    // Un PAR RGBW quatre canaux n'a pas de master dimmer : le patch doit
    // accepter ses quatre composantes telles quelles.
    const rgbw = fixture("rgbw", "wash-fixe", [
      { address: 1, fn: "rouge" },
      { address: 2, fn: "vert" },
      { address: 3, fn: "bleu" },
      { address: 4, fn: "blanc" },
    ]);
    expect(validatePatch(patchWith(rgbw)).ok).toBe(true);

    const roueSansCanal = fixture("roue-sans-canal", "wash-fixe", [
      { address: 1, fn: "dimmer" },
    ]);
    roueSansCanal.colorWheel = [{ slot: 0, hue: 0 }];
    expect(errorsOf(patchWith(roueSansCanal))).toContain("colorWheel interdit");
  });
});

describe("migration des versions antérieures", () => {
  /** Patch version 1 : ni hauteur de pont, ni type d'accroche. */
  function versionOne(): Record<string, unknown> {
    const current = patchWith(lyre("lyre-1", 10), wash("wash-1", 1));
    const fixtures = current.fixtures.map((entry) => {
      const copy = structuredClone(entry) as unknown as Record<string, unknown>;
      delete (copy.placement as Record<string, unknown>).mount;
      return copy;
    });
    return {
      version: 1,
      room: { width: 10, depth: 8, height: 4 },
      fixtures,
      transport: { protocol: "open-dmx", device: "" },
    };
  }

  test("complète la hauteur de pont et l'accroche des appareils", () => {
    const migrated = migratePatch(versionOne());
    const result = validatePatch(migrated);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.patch.version).toBe(PATCH_VERSION);
    expect(result.patch.room.trussHeight).toBe(3.5);
    // La lyre est à 3 m, au-dessus de 60 % de la hauteur : elle était au pont.
    expect(result.patch.fixtures[0]?.placement.mount).toBe("pont");
    expect(result.patch.screen).toEqual(defaultScreen(result.patch.room));
  });

  test("parsePatch accepte un patch version 1", () => {
    const result = parsePatch(JSON.stringify(versionOne()));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.patch.version).toBe(PATCH_VERSION);
  });

  test("migre un patch version 2 en ajoutant l'écran par défaut", () => {
    const current = createEmptyPatch();
    const legacy: Record<string, unknown> = { ...current, version: 2 };
    delete legacy.screen;

    const result = validatePatch(migratePatch(legacy));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.patch.version).toBe(PATCH_VERSION);
    expect(result.patch.screen).toEqual(defaultScreen(current.room));
  });

  test("ne touche pas un patch déjà en version courante", () => {
    const patch = createEmptyPatch();

    expect(migratePatch(patch)).toEqual(patch);
  });

  test("laisse une version inconnue à la validation", () => {
    const value = { ...versionOne(), version: 7 };

    expect(migratePatch(value)).toBe(value);
    expect(validatePatch(value).ok).toBe(false);
  });

  test("refuse un pont au-dessus du plafond", () => {
    const patch = createEmptyPatch();
    patch.room.trussHeight = patch.room.height + 1;

    const result = validatePatch(patch);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join(" ")).toContain("trussHeight");
  });

  test("refuse une accroche inconnue", () => {
    const patch = patchWith(wash("wash-1", 1));
    const fixture = patch.fixtures[0];
    if (fixture === undefined) throw new Error("appareil absent");
    fixture.placement.mount = "plafond" as unknown as Fixture["placement"]["mount"];

    const result = validatePatch(patch);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join(" ")).toContain("placement.mount");
  });
});

describe("persistance", () => {
  test("sérialise puis relit un patch identique", () => {
    const patch = patchWith(lyre("lyre-1", 10), wash("wash-1", 1));
    const json = serializePatch(patch);

    expect(json).toContain('\n  "version": 6');
    expect(parsePatch(json)).toEqual({ ok: true, patch });
  });

  test("migre un patch version 3 en ajoutant les points personnalisés", () => {
    const current = createEmptyPatch();
    const legacy: Record<string, unknown> = { ...current, version: 3 };
    delete legacy.points;

    const result = validatePatch(migratePatch(legacy));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.patch.version).toBe(PATCH_VERSION);
    expect(result.patch.points).toEqual([]);
  });

  test("migre un patch version 4 en mode écran activé par défaut", () => {
    const current = createEmptyPatch();
    const legacy: Record<string, unknown> = { ...current, version: 4 };
    delete legacy.screenEnabled;

    const result = validatePatch(migratePatch(legacy));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.patch.version).toBe(PATCH_VERSION);
    expect(result.patch.screenEnabled).toBe(true);
  });

  test("accepte le mode sans écran et refuse une valeur non booléenne", () => {
    const current = createEmptyPatch();
    const sansEcran = validatePatch({ ...current, screenEnabled: false });
    expect(sansEcran.ok).toBe(true);
    if (sansEcran.ok) expect(sansEcran.patch.screenEnabled).toBe(false);
    const invalide = validatePatch({ ...current, screenEnabled: "non" });
    expect(invalide.ok).toBe(false);
  });

  test("refuse des points personnalisés invalides", () => {
    const current = createEmptyPatch();
    const result = validatePatch({
      ...current,
      points: [
        { id: "auto-interdit", name: "Interdit", position: { x: 0, y: 1, z: 0 }, kind: "custom" },
        { id: "hors-salle", name: "Hors salle", position: { x: 99, y: 1, z: 0 }, kind: "custom" },
        { id: "type-inconnu", name: "Type", position: { x: 0, y: 1, z: 0 }, kind: "inconnu" },
      ],
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    const joined = result.errors.join(" ");
    expect(joined).toContain("auto- réservé");
    expect(joined).toContain("dans la salle");
    expect(joined).toContain("type de point inconnu");
  });
  test("parsePatch ne lève pas sur un JSON invalide", () => {
    const result = parsePatch("{ pas du json");

    expect(result.ok).toBe(false);
  });

  test("loadPatch renvoie le patch vide sur une valeur corrompue", () => {
    useStorage(fakeStorage({ [PATCH_STORAGE_KEY]: "{ corrompu" }));

    expect(loadPatch()).toEqual(createEmptyPatch());
  });

  test("loadPatch renvoie le patch vide sur un patch invalide", () => {
    useStorage(fakeStorage({ [PATCH_STORAGE_KEY]: JSON.stringify({ version: 1 }) }));

    expect(loadPatch()).toEqual(createEmptyPatch());
  });

  test("loadPatch et savePatch ne lèvent jamais si le stockage est bloqué", () => {
    blockStorage();

    expect(() => loadPatch()).not.toThrow();
    expect(loadPatch()).toEqual(createEmptyPatch());
    expect(() => savePatch(createEmptyPatch())).not.toThrow();
  });

  test("savePatch puis loadPatch redonnent le même patch", () => {
    useStorage(fakeStorage());
    const patch = patchWith(wash("wash-1", 1));

    savePatch(patch);

    expect(loadPatch()).toEqual(patch);
  });

  test("savePatch recopie aussi le patch vers l'émetteur durable", () => {
    useStorage(fakeStorage());
    const seen: Array<[string, unknown]> = [];
    setDmxPersistSink((part, value) => seen.push([part, value]));
    const patch = patchWith(wash("wash-1", 1));

    try {
      savePatch(patch);
    } finally {
      setDmxPersistSink(null);
    }

    expect(seen).toHaveLength(1);
    expect(seen[0]?.[0]).toBe("patch");
    expect(seen[0]?.[1]).toEqual(patch);
  });
});
