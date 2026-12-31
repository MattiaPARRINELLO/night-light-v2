/**
 * Gabarits d'appareils prêts à l'emploi.
 *
 * Un gabarit décrit les canaux sans adresse : c'est l'instanciation qui les
 * place dans l'univers, un appareil à la fois. Ces profils couvrent le matériel
 * courant d'une petite salle. Un appareil absent de la liste s'ajoute à la main
 * dans l'interface, sans modifier ce fichier.
 */

import { DEFAULT_PAN_RANGE_DEG, DEFAULT_TILT_RANGE_DEG } from "./placement";
import { UNIVERSE_SIZE } from "./patch";
import type { ChannelSlot, ColorWheelStop, Fixture, FixtureCategory } from "./types";

/** Canal sans adresse : l'adresse est allouée à l'instanciation. */
export type TemplateChannel = Omit<ChannelSlot, "address">;

export interface FixtureTemplate {
  /** Identifiant stable, slug. */
  id: string;
  name: string;
  category: FixtureCategory;
  channels: TemplateChannel[];
  /** Amplitude mécanique du pan, 360° par défaut. */
  panRangeDeg?: number;
  /** Amplitude mécanique du tilt, 180° par défaut. */
  tiltRangeDeg?: number;
  /**
   * Roue de couleurs du gabarit, présente si et seulement si un canal `couleur`
   * existe. Le modèle l'exige, sans quoi le directeur n'aurait pas de valeur de
   * repli pour ce canal.
   */
  colorWheel?: ColorWheelStop[];
}

/** Ordre des canaux imposé par le profil de chaque appareil. */
export const TEMPLATES: readonly FixtureTemplate[] = [
  {
    id: "par-rgbw-4ch",
    name: "PAR RGBW 4 canaux",
    category: "wash-fixe",
    // Quatre canaux, c'est rouge, vert, bleu, blanc : ce PAR n'a pas de master
    // dimmer, l'intensité passe par les composantes.
    channels: [{ fn: "rouge" }, { fn: "vert" }, { fn: "bleu" }, { fn: "blanc" }],
  },
  {
    id: "wash-rgbw-9ch",
    name: "Wash RGBW 9 canaux",
    category: "wash-mobile",
    panRangeDeg: 360,
    tiltRangeDeg: 180,
    channels: [
      { fn: "pan" },
      { fn: "tilt" },
      { fn: "dimmer" },
      { fn: "strobe" },
      { fn: "rouge" },
      { fn: "vert" },
      { fn: "bleu" },
      { fn: "blanc" },
      { fn: "macro" },
    ],
  },
  {
    id: "wash-rgbw-11ch",
    name: "Wash mobile RGBW 11 canaux",
    category: "wash-mobile",
    // Ordre du matériel : pan, tilt, vitesse pan/tilt, dimmer maître, flicker,
    // rouge, vert, bleu, blanc, puis deux canaux macro intégrés inutilisables
    // (laissés réservés et à zéro pour ne pas décaler l'adressage).
    channels: [
      { fn: "pan" },
      { fn: "tilt" },
      { fn: "vitesse" },
      { fn: "dimmer" },
      { fn: "strobe" },
      { fn: "rouge" },
      { fn: "vert" },
      { fn: "bleu" },
      { fn: "blanc" },
      { fn: "reserve" },
      { fn: "reset" },
    ],
    panRangeDeg: 360,
    tiltRangeDeg: 180,
  },
  {
    id: "lyre-spot-13ch",
    name: "Lyre spot 13 canaux",
    category: "lyre",
    channels: [
      { fn: "pan" },
      { fn: "pan-fin" },
      { fn: "tilt" },
      { fn: "tilt-fin" },
      { fn: "vitesse" },
      { fn: "dimmer" },
      { fn: "strobe" },
      { fn: "couleur" },
      { fn: "gobo" },
      { fn: "prisme" },
      { fn: "macro" },
      { fn: "blanc" },
      { fn: "zoom" },
    ],
    colorWheel: [
      { slot: 0, hue: 0 },
      { slot: 16, hue: 30 },
      { slot: 32, hue: 60 },
      { slot: 48, hue: 120 },
      { slot: 64, hue: 180 },
      { slot: 80, hue: 240 },
      { slot: 96, hue: 300 },
    ],
  },
  {
    id: "strobe-2ch",
    name: "Strobe 2 canaux",
    category: "strobe",
    channels: [{ fn: "dimmer" }, { fn: "strobe" }],
  },
  {
    id: "barre-rgbw-7ch",
    name: "Barre RGBW 7 canaux",
    category: "barre",
    channels: [
      { fn: "dimmer" },
      { fn: "rouge" },
      { fn: "vert" },
      { fn: "bleu" },
      { fn: "blanc" },
      { fn: "strobe" },
      { fn: "macro" },
    ],
  },
  {
    id: "par-rgb-strobe-5ch",
    name: "PAR 5 canaux dimmer RGB + strobe",
    category: "wash-fixe",
    // Ordre du matériel : dimmer, rouge, vert, bleu, strobe. Sans blanc, le
    // blanc est synthétisé en R+G+B ; le strobe suit la table mesurée de 8 à
    // 255, avec le palier allumé fixe de 0 à 7.
    channels: [
      { fn: "dimmer" },
      { fn: "rouge" },
      { fn: "vert" },
      { fn: "bleu" },
      { fn: "strobe" },
    ],
  },
  {
    id: "dymano-scan-led-9ch",
    name: "Dymano Scan LED 9 canaux",
    category: "scanner",
    // Manuel Dymano Scan LED : miroir 170° / 80°, ouverture 15°, LED blanche
    // 30 W, roue de 7 couleurs + blanc + demi-couleurs, roue de 7 gobos.
    // CH1 strobe, CH2 dimmer, CH3 pan, CH4 tilt, CH5 vitesse miroir,
    // CH6 roue de couleurs, CH7 roue de gobos, CH8 programme auto/son laissé
    // au repos (0 = aucune action), CH9 reset matériel.
    panRangeDeg: 170,
    tiltRangeDeg: 80,
    channels: [
      { fn: "strobe" },
      { fn: "dimmer" },
      { fn: "pan" },
      { fn: "tilt" },
      { fn: "vitesse" },
      { fn: "couleur" },
      { fn: "gobo" },
      { fn: "macro" },
      { fn: "reset" },
    ],
    // Un cran par plage du manuel, placé au milieu de sa bande DMX. Les
    // demi-couleurs gardent une saturation plus douce que les crans pleins ;
    // le blanc est un filtre sans saturation (slot 0, bande 0 à 7).
    colorWheel: [
      { slot: 0, hue: 0, saturation: 0 },
      { slot: 10, hue: 280, saturation: 0.45 },
      { slot: 20, hue: 280, saturation: 0.9 },
      { slot: 28, hue: 200, saturation: 0.8 },
      { slot: 36, hue: 120, saturation: 0.95 },
      { slot: 44, hue: 160, saturation: 0.8 },
      { slot: 52, hue: 195, saturation: 0.9 },
      { slot: 60, hue: 265, saturation: 0.75 },
      { slot: 68, hue: 325, saturation: 0.85 },
      { slot: 76, hue: 285, saturation: 0.85 },
      { slot: 84, hue: 235, saturation: 0.95 },
      { slot: 92, hue: 145, saturation: 0.75 },
      { slot: 100, hue: 55, saturation: 0.95 },
      { slot: 108, hue: 40, saturation: 0.95 },
      { slot: 116, hue: 25, saturation: 0.95 },
      { slot: 124, hue: 20, saturation: 0.5 },
    ],
  },
];

/**
 * Instancie un gabarit à une adresse de départ.
 *
 * L'appareil n'a pas de position connue à la création : le placement neutre
 * laisse l'utilisateur le régler ensuite dans l'interface. La roue est copiée
 * pour qu'une modification d'un appareil ne contamine pas le gabarit.
 */
export function instantiateTemplate(
  template: FixtureTemplate,
  startAddress: number,
  id: string,
  name?: string,
): Fixture {
  const channelCount = template.channels.length;
  const lastAddress = startAddress + channelCount - 1;

  if (!Number.isInteger(startAddress) || startAddress < 1) {
    throw new Error(
      `adresse de départ ${startAddress} invalide pour ${channelCount} canaux : ` +
        "l'adresse doit être un entier supérieur ou égal à 1",
    );
  }
  if (lastAddress > UNIVERSE_SIZE) {
    throw new Error(
      `adresse de départ ${startAddress} invalide pour ${channelCount} canaux : ` +
        `le dernier canal ${lastAddress} dépasse ${UNIVERSE_SIZE}`,
    );
  }

  const fixture: Fixture = {
    id,
    name: name ?? template.name,
    category: template.category,
    channels: template.channels.map((channel, index) => ({
      ...channel,
      address: startAddress + index,
    })),
    placement: {
      position: { x: 0, y: 0, z: 0 },
      orientation: {
        panZeroDeg: 0,
        tiltZeroDeg: 0,
        panRangeDeg: template.panRangeDeg ?? DEFAULT_PAN_RANGE_DEG,
        tiltRangeDeg: template.tiltRangeDeg ?? DEFAULT_TILT_RANGE_DEG,
      },
      invert: { pan: false, tilt: false },
    },
  };

  if (template.colorWheel !== undefined) {
    fixture.colorWheel = template.colorWheel.map((stop) => ({ ...stop }));
  }

  return fixture;
}
