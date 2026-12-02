/**
 * Directeur DMX : d'un `FrameState` vers un univers de 512 octets (#146, #147).
 *
 * Le rendu canvas et les projecteurs racontent le même spectacle. Le directeur
 * ne produit donc rien de neuf : il relit la couleur, l'énergie et le refrain
 * déjà calculés pour l'image, puis les traduit en valeurs DMX. Il reste une
 * fonction pure, sans réseau ni minuterie, pour être testable sans matériel.
 *
 * Les accents de #147 (impact, temps fort) ajoutent un strobe et un flash de
 * dimmer, dans la limite du budget de flashs et du mode réduit. Les effets
 * manuels restent hors de ce module, voir #152.
 */
import type { FrameState } from "../families/types";
import type { RenderSettings } from "../../types";
import { aimAngles, degreesToDmx, type Point3 } from "./aim";
import { canApply } from "./capabilities";
import { hslToRgbw, nearestWheelStop } from "./color";
import { UNIVERSE_SIZE } from "./patch";
import type { AimZone, ChannelSlot, Fixture, Patch } from "./types";
import { TUNING } from "./tuning";
import { zoneAimPoint, zoneCenterPoint } from "./zone";

export interface DirectorInput {
  frame: FrameState;
  settings: RenderSettings;
  patch: Patch;
  /** Univers imposé par un effet manuel, prioritaire. Voir #152. */
  override?: Uint8Array | null;
}

/** Univers complet de 512 octets. Index 0 = adresse 1. */
export function direct(input: DirectorInput): Uint8Array {
  const univers = new Uint8Array(UNIVERSE_SIZE);

  // Le blackout coupe tout, y compris un éventuel override : c'est la sécurité
  // de salle, elle doit passer avant toute autre intention lumineuse.
  if (input.settings.blackout) return univers;

  if (input.override !== undefined && input.override !== null) {
    if (input.override.length !== UNIVERSE_SIZE) {
      throw new Error(
        `override de ${input.override.length} octets au lieu de ${UNIVERSE_SIZE}`,
      );
    }
    univers.set(input.override);
    return univers;
  }

  // L'ordre du patch n'a pas à décider de la couleur d'un appareil : on trie
  // par identifiant pour que deux appels identiques donnent le même univers.
  const fixtures = [...input.patch.fixtures].sort((a, b) => compareIds(a.id, b.id));
  checkAddresses(fixtures);

  // Les accents sont communs à toute la salle : un impact ou un temps fort
  // frappe l'univers entier, pas un appareil après l'autre. Les calculer une
  // fois évite qu'une même frame donne des strobes différents selon le patch.
  const accents = accentsFor(input.frame, input.settings);

  fixtures.forEach((fixture, index) => {
    const base = clamp01(input.frame.intensity / TUNING.intensityScale);
    const energy = clamp01(input.frame.energy);
    const chorus = clamp01(input.frame.chorus ?? 0);

    // Même à faible énergie l'appareil reste visible, puis l'énergie prend le
    // relais et le refrain ajoute sa couche : trois termes qui ne s'annulent pas.
    const dimmer01 = clamp01(
      base * (TUNING.dimmerFloor + TUNING.dimmerGain * energy) + TUNING.chorusBoost * chorus,
    );
    const lightness = clamp01(TUNING.baseLightness + TUNING.lightnessGain * base);
    const teinte = index % 2 === 0 ? input.frame.palette.hue : input.frame.palette.accent;

    if (canApply(fixture, "couleur")) {
      writeColor(univers, fixture, teinte, input.frame.palette.saturation, lightness, dimmer01);
    }

    // Le flash ne monte que le dimmer : éclaircir la couleur reviendrait à
    // délaver la palette au lieu de faire clignoter l'appareil.
    writeChannel(
      univers,
      findChannel(fixture, "dimmer"),
      Math.round(255 * clamp01(dimmer01 + accents.flash)),
    );

    // Sans capacité de strobe, le canal reste à zéro : on ne touche pas à un
    // canal que l'appareil ne sait pas interpréter.
    if (canApply(fixture, "strobe")) {
      writeChannel(univers, findChannel(fixture, "strobe"), accents.strobeDmx);
    }

    if (canApply(fixture, "mouvement")) {
      const target = targetFor(input.patch.zone, fixture, index, input.frame);
      writeMovement(univers, fixture, input.frame, target);
    }
  });

  return univers;
}

/**
 * Point visé par un appareil.
 *
 * Un appareil mobile balaie la zone utile selon la musique ; un appareil fixe
 * n'a pas de moteur et vise le centre de la zone, ce qui sert au simulateur et
 * garde une règle unique pour tout le patch.
 */
function targetFor(
  zone: AimZone,
  fixture: Fixture,
  index: number,
  frame: FrameState,
): Point3 {
  if (fixture.category === "lyre" || fixture.category === "wash-mobile") {
    return zoneAimPoint(zone, index, frame.beatIndex, frame.beatPhase);
  }
  return zoneCenterPoint(zone);
}

/** Accents lumineux d'une frame : strobe codé en DMX et flash de dimmer. */
interface Accents {
  strobeDmx: number;
  flash: number;
}

/**
 * Traduit l'âge d'un impact et d'un temps fort en accents.
 *
 * Le strobe suit une fréquence : plus l'événement est récent, plus elle est
 * haute. Le flash, lui, ne dépend que du budget de flashs de l'utilisateur.
 * Le mode réduit annule les deux, sans toucher au reste de l'univers.
 */
function accentsFor(frame: FrameState, settings: RenderSettings): Accents {
  if (settings.reduced) return { strobeDmx: 0, flash: 0 };

  // 1.5 est le maximum du réglage : à 1.5 on ouvre tout le budget, à 0 rien.
  const budget = clamp01(settings.flashes / 1.5);
  const impact = clamp01(1 - frame.dropAge / TUNING.dropStrobeWindowSec);
  const tempsFort = clamp01(1 - frame.beatAge / TUNING.beatStrobeWindowSec);
  const frequence = Math.max(
    TUNING.dropStrobeHz * impact,
    TUNING.beatStrobeHz * tempsFort,
  );

  return {
    strobeDmx: Math.round(
      clamp01(frequence / TUNING.strobeMaxHz) * budget * 255,
    ),
    flash: clamp01(
      budget * (TUNING.dropFlashGain * impact + TUNING.beatFlashGain * tempsFort),
    ),
  };
}

/** Teinte appliquée par la palette, puis projetée sur le matériel de l'appareil. */
function writeColor(
  univers: Uint8Array,
  fixture: Fixture,
  hue: number,
  saturation: number,
  lightness: number,
  dimmer01: number,
): void {
  const rouge = findChannel(fixture, "rouge");
  const vert = findChannel(fixture, "vert");
  const bleu = findChannel(fixture, "bleu");
  const blanc = findChannel(fixture, "blanc");

  // Un mélange RVB l'emporte sur la roue : c'est la manière la plus fine de
  // suivre la palette. Le canal blanc éventuel est traité comme un quatrième
  // canal du mélange, sauf sur une lyre où il ne sert qu'au segment dédié.
  if (rouge !== undefined || vert !== undefined || bleu !== undefined) {
    const color = hslToRgbw(hue, clamp01(saturation), lightness);
    writeChannel(univers, rouge, Math.round(color.r * dimmer01));
    writeChannel(univers, vert, Math.round(color.g * dimmer01));
    writeChannel(univers, bleu, Math.round(color.b * dimmer01));
    writeChannel(univers, blanc, Math.round(color.w * dimmer01));
    return;
  }

  const roue = findChannel(fixture, "couleur");
  if (roue !== undefined && fixture.colorWheel !== undefined) {
    const slot = nearestWheelStop(fixture.colorWheel, hue);
    // Sur une roue, la teinte est un choix discret sans intensité propre : le
    // dimmer porte toute la lumière.
    writeChannel(univers, roue, slot);
    return;
  }

  if (blanc !== undefined) {
    writeChannel(univers, blanc, Math.round(255 * dimmer01));
  }
}

/**
 * Pan et tilt dérivés de la position de l'appareil et du point visé dans la
 * zone. Le balayage ne vit plus ici : la cible porte déjà le déplacement dans
 * la zone utile, calculé pour que deux frames identiques donnent le même tour.
 */
function writeMovement(
  univers: Uint8Array,
  fixture: Fixture,
  frame: FrameState,
  target: Point3,
): void {
  const { panDeg, tiltDeg } = aimAngles(fixture.placement.position, target);

  // Le tilt ne suit pas la zone : il lève les faisceaux pendant une montée et
  // les abaisse à l'impact, pour que le corps suive la musique.
  const tiltCible =
    tiltDeg +
    TUNING.tiltLiftDeg * clamp01(frame.build) -
    TUNING.tiltDropDeg * clamp01(frame.drop);

  const { panRangeDeg, tiltRangeDeg, panZeroDeg, tiltZeroDeg } = fixture.placement.orientation;
  const { pan: invertPan, tilt: invertTilt } = fixture.placement.invert;

  writeChannel(
    univers,
    findChannel(fixture, "pan"),
    degreesToDmx(panDeg, panZeroDeg, panRangeDeg, invertPan),
  );
  writeChannel(
    univers,
    findChannel(fixture, "tilt"),
    degreesToDmx(tiltCible, tiltZeroDeg, tiltRangeDeg, invertTilt),
  );
}

/** Écrit une valeur sur un canal, en respectant min, max et inversion. */
function writeChannel(univers: Uint8Array, slot: ChannelSlot | undefined, raw: number): void {
  if (slot === undefined) return;

  const min = slot.min ?? 0;
  const max = slot.max ?? 255;
  const scaled = Math.round(min + ((max - min) * clamp(raw, 0, 255)) / 255);
  const value = slot.invert === true ? 255 - scaled : scaled;

  // Uint8Array tronque modulo 256 : une valeur aberrante deviendrait un flash
  // imprévisible. On borne avant d'écrire.
  univers[slot.address - 1] = clamp(Math.round(value), 0, 255);
}

/** Vérifie les adresses une fois pour toutes avant d'écrire le moindre octet. */
function checkAddresses(fixtures: readonly Fixture[]): void {
  const owners = new Map<number, string>();

  for (const fixture of fixtures) {
    for (const channel of fixture.channels) {
      if (
        !Number.isInteger(channel.address) ||
        channel.address < 1 ||
        channel.address > UNIVERSE_SIZE
      ) {
        throw new Error(
          `adresse ${channel.address} de ${fixture.id} hors de 1..${UNIVERSE_SIZE}`,
        );
      }

      const owner = owners.get(channel.address);
      if (owner !== undefined) {
        throw new Error(
          `adresse ${channel.address} partagée par ${owner} et ${fixture.id}`,
        );
      }
      owners.set(channel.address, fixture.id);
    }
  }
}

function findChannel(fixture: Fixture, fn: ChannelSlot["fn"]): ChannelSlot | undefined {
  return fixture.channels.find((channel) => channel.fn === fn);
}

/** Comparaison d'identifiants sans dépendre de la locale de la machine. */
function compareIds(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}
