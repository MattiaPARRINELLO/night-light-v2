/**
 * Éclairage salle : la salle entière en blanc plein, tous projecteurs ouverts.
 *
 * Effet intégré et universel : il ne dépend ni des identifiants du patch ni des
 * valeurs enregistrées dans un preset. Chaque appareil est piloté d'après sa
 * catégorie, sa position et son orientation réelles :
 * - tout le monde en blanc, dimmer au maximum, strobe coupé, gobos ouverts ;
 * - le wash mobile pointe droit au plafond ;
 * - les scanners (et autres têtes à pan/tilt) visent le mur du fond devant.
 *
 * Le calcul sort directement de l'univers, sans fondu ni lissage : c'est un
 * interrupteur de lumière, pas une transition de show.
 */

import { axisMotorBounds, aimAngles, degreesToDmx, type Point3 } from "./aim";
import { UNIVERSE_SIZE } from "./patch";
import type { ChannelSlot, Fixture, Patch } from "./types";

export const HOUSE_LIGHT_PRESET_ID = "eclairage-salle";

export function isHouseLightPresetId(id: string | null | undefined): boolean {
  return id === HOUSE_LIGHT_PRESET_ID;
}

function axisDmx(fixture: Fixture, axis: "pan" | "tilt", deg: number): number {
  const bounds = axisMotorBounds(fixture.placement.orientation, axis);
  const invert = axis === "pan" ? fixture.placement.invert.pan : fixture.placement.invert.tilt;
  return degreesToDmx(deg, bounds.minDeg, bounds.spanDeg, invert);
}

function scaled(slot: ChannelSlot, raw: number): number {
  const min = slot.min ?? 0;
  const max = slot.max ?? 255;
  const value = Math.round(min + ((max - min) * Math.min(255, Math.max(0, raw))) / 255);
  return slot.invert === true ? 255 - value : value;
}

function openGoboValue(): number {
  // Le manuel Dymano ouvre la roue sous 8 et dans la bande 120-127. On vise le
  // milieu de la seconde bande : elle répond sur le matériel même quand la
  // valeur 0 laisse la roue sur son gobo courant.
  return 124;
}

function channelRaw(
  fixture: Fixture,
  slot: ChannelSlot,
  pan: number,
  tilt: number,
): number {
  switch (slot.fn) {
    case "dimmer":
    case "rouge":
    case "vert":
    case "bleu":
    case "blanc":
      return 255;
    case "strobe":
      return 0;
    case "couleur":
      return fixture.colorWheel?.find((stop) => stop.saturation === 0)?.slot ?? 0;
    case "gobo":
      return openGoboValue();
    case "macro":
    case "prisme":
    case "zoom":
    case "reset":
    case "reserve":
      return 0;
    case "vitesse":
      return fixture.category === "wash-mobile" ? 0 : 255;
    case "pan":
      return pan;
    case "tilt":
      return tilt;
    default:
      return 0;
  }
}

/** Univers de l'éclairage salle, superposé à l'univers courant. */
export function overlayHouseLight(base: Uint8Array, patch: Patch): Uint8Array {
  const univers = Uint8Array.from(base.slice(0, UNIVERSE_SIZE));
  if (univers.length < UNIVERSE_SIZE) {
    const padded = new Uint8Array(UNIVERSE_SIZE);
    padded.set(univers);
    univers.set(padded);
  }
  const frontTarget: Point3 = {
    x: 0,
    y: Math.max(0.5, patch.room.height / 2),
    z: Math.max(0.5, patch.room.depth / 2),
  };
  for (const fixture of patch.fixtures) {
    let pan = 0;
    let tilt = 0;
    const hasPan = fixture.channels.some((channel) => channel.fn === "pan");
    const hasTilt = fixture.channels.some((channel) => channel.fn === "tilt");
    if (hasPan || hasTilt) {
      if (fixture.category === "wash-mobile") {
        pan = axisDmx(fixture, "pan", 0);
        tilt = axisDmx(fixture, "tilt", 90);
      } else {
        const aimed = aimAngles(fixture.placement.position, frontTarget);
        pan = axisDmx(fixture, "pan", aimed.panDeg);
        tilt = axisDmx(fixture, "tilt", aimed.tiltDeg);
      }
    }
    for (const slot of fixture.channels) {
      const raw = channelRaw(fixture, slot, pan, tilt);
      const index = slot.address - 1;
      if (index < 0 || index >= UNIVERSE_SIZE) continue;
      univers[index] = scaled(slot, raw);
    }
  }
  return univers;
}
