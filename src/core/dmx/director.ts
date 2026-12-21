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
import {
  aimAngles,
  degreesToDmx,
  degreesToDmx16,
  motorDegreesToDmx,
  motorDegreesToDmx16,
  usableSpanDeg,
  type Point3,
} from "./aim";
import {
  ambientFloor,
  ambientLook,
  mixAmbientLook,
  mixHue,
  soloAmbientLook,
  type AmbientPattern,
  type SoloAmbientPattern,
} from "./ambient";
import { lightArc, type LightArc } from "./arc";
import {
  applyAxisDelta,
  axisDmxForAngle,
  calibrationCorrection,
  type AxisCorrection,
} from "./calibration";
import { canApply } from "./capabilities";
import { compileCue, type CompiledCuePlan } from "./compiler";
import { hslToRgbw, nearestWheelStop, perceptualDimmer } from "./color";
import { dropChoreography, type DropChoreography } from "./drop";
import { negativeSpaceFor, plannedDuckDepth, soloSourceRank } from "./duck";
import {
  cueFlashCap,
  cueStrobeCap,
  cueWhiteAllowed,
  rhythmHitAt,
} from "./patterns";
import { envelopeAt } from "./envelope";
import { hash01 } from "./hash";
import { doubleKickFor, fixtureSide, kickApplies } from "./kick";
import {
  blendContrast,
  lookAtCue,
  lookAtFrame,
  soloLookAtCue,
  soloLookAtFrame,
  type LookColorPolicy,
  type LookState,
  type SoloLookState,
} from "./looks";
import { mobileAim } from "./mobileShow";
import {
  movementPoint,
  pairMovementPoint,
  planMovement,
  type MovementLimits,
} from "./movements";
import { UNIVERSE_SIZE } from "./patch";
import {
  spatialDevicesForEffect,
  spatialDirectives,
  spatialTargetPoint,
  SPATIAL_PRIMITIVE_BY_LOOK,
  type SpatialDirective,
} from "./primitives";
import { isMobile, rigProfile, type RigMode } from "./rig";
import { cueColorAt } from "../score";
import { spatialRoom, type SpatialFixture } from "./spatial";
import { heldStrobeFrequency, strobeChannelDmx, strobeFor } from "./strobe";
import type {
  AimZone,
  ChannelSlot,
  Fixture,
  Patch,
  ProjectionScreen,
  Room,
} from "./types";
import { TUNING } from "./tuning";
import { zoneCenterPoint } from "./zone";

export interface DirectorInput {
  frame: FrameState;
  settings: RenderSettings;
  patch: Patch;
  /** Univers imposé par un effet manuel, prioritaire. Voir #152. */
  override?: Uint8Array | null;
  /**
   * Plan de cue déjà compilé, pour les outils et les tests. Absent, le plan
   * est compilé depuis `frame.cue`.
   */
  cuePlan?: CompiledCuePlan | null;
  /**
   * Teinte réellement affichée par la projection, en degrés.
   *
   * Absente ou aberrante, le directeur retombe sur `frame.palette.hue`. Le
   * navigateur la mesure sur le canvas : c'est ce qui garantit que la salle
   * suive le mur, y compris quand la scène affiche son accent.
   */
  screenHue?: number | null;
}

/** Univers complet de 512 octets. Index 0 = adresse 1. */
export function direct(input: DirectorInput): Uint8Array {
  const univers = new Uint8Array(UNIVERSE_SIZE);

  // Le blackout coupe les effets et remet les moteurs à zéro, mais garde une
  // mini ambiance blanche légère pour ne pas plonger la salle dans le noir.
  // C'est la sécurité de salle : elle doit passer avant toute autre intention
  // lumineuse, y compris un éventuel override.
  if (input.settings.blackout) {
    const LEVEL = 0.45;
    const fixtures = [...input.patch.fixtures].sort((a, b) => compareIds(a.id, b.id));
    checkAddresses(fixtures);
    for (const fixture of fixtures) {
      const { panRangeDeg, tiltRangeDeg, panZeroDeg, tiltZeroDeg } = fixture.placement.orientation;
      const { pan: invertPan, tilt: invertTilt } = fixture.placement.invert;
      writeAxis(univers, fixture, "pan", panZeroDeg, panZeroDeg, panRangeDeg, invertPan);
      writeAxis(univers, fixture, "tilt", tiltZeroDeg, tiltZeroDeg, tiltRangeDeg, invertTilt);
      if (canApply(fixture, "couleur")) {
        writeColor(univers, fixture, 0, 0, 1, LEVEL);
      }
      writeChannel(univers, findChannel(fixture, "dimmer"), Math.round(255 * LEVEL));
      writeChannel(univers, findChannel(fixture, "strobe"), 0);
    }
    return univers;
  }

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
  // Sortie de fin de morceau : la salle suit la projection jusqu'au noir. Sans
  // ce facteur, le plancher d'ambiance du directeur laisserait les appareils
  // allumés après la dernière image.
  const sortie =
    input.frame.outro !== undefined && Number.isFinite(input.frame.outro)
      ? clamp01(input.frame.outro)
      : 1;
  // Veilleuse entre deux morceaux : plancher d'éclairage continu, pas une
  // sortie partielle. Dès qu'elle prend le relais (sortie nulle ou inférieure),
  // elle remplace tous les effets, accents et strobes, y compris le strobe
  // logiciel des appareils sans canal dédié, et n'émet qu'à son faible niveau.
  const veilleuse =
    input.frame.veilleuse !== undefined && Number.isFinite(input.frame.veilleuse)
      ? clamp01(input.frame.veilleuse)
      : 0;
  const veilleuseActive = veilleuse > 0.001 && veilleuse >= sortie;

  // Une salle à un seul appareil : cet appareil est toute la lumière, son
  // plancher doit donc monter au lieu de descendre (voir `singleFloorScale`).
  const singleFixture = fixtures.length === 1;
  const rig = rigProfile(input.patch);
  // Couple exact fixe + mobile : deux appareils dont une seule tête mobile.
  // Toute la chorégraphie de drop du couple passe par ce prédicat unique.
  const isPair = fixtures.length === 2 && rig.mobileCount === 1;
  const inDropScene =
    input.frame.scene.role === "drop" || input.frame.scene.reason === "drop";
  // Une chorégraphie de drop n'a de sens qu'avec une seule lampe ou le couple
  // fixe + mobile : avec plus d'appareils, un impact se lit déjà par le jeu des
  // côtés et des strobes. Un appareil seul a besoin d'une séquence à lui, le
  // couple en reprend le creux, le blinder et le voyage de teinte.
  const dropChoreo: DropChoreography = singleFixture
    ? dropChoreography(input.frame, input.settings)
    : isPair && inDropScene
      ? dropChoreography(input.frame, input.settings, true)
      : {
          phase: "aucune",
          white: 0,
          hueMix: 0,
          color: "accent",
          glow: 0,
          whiteSpike: false,
          strobeStyle: "couleur",
          strength: 0,
          rank: 0,
          blackoutSec: 0,
          whiteSec: 0,
          afterglowSec: 0,
        };
  // Un accent n'a de sens que s'il y a une ambiance autour : un appareil seul
  // tient le fond de la salle, même si le patch le déclare en accent.
  const isAmbient = (fixture: Fixture): boolean =>
    fixture.role !== "accent" || singleFixture;
  // Teinte que la salle doit suivre : ce que le mur affiche vraiment, quand le
  // navigateur a pu le mesurer. Sinon la palette de la scène, qui reste la
  // meilleure intention connue du directeur.
  const screenHue =
    input.screenHue !== undefined &&
    input.screenHue !== null &&
    Number.isFinite(input.screenHue)
      ? input.screenHue
      : input.frame.palette.hue;

  // Les appareils mobiles se répartissent dans la figure selon leur position
  // réelle gauche vers droite : ni l'ordre du patch ni l'identifiant ne
  // décident du rang. Un patch à un seul appareil garde le rang zéro.
  const spatial = spatialRoom(input.patch);
  const spatialById = new Map(spatial.fixtures.map((entry) => [entry.fixtureId, entry]));
  const fixtureById = new Map(fixtures.map((fixture) => [fixture.id, fixture]));
  const mobileRank = new Map<string, number>();
  let mobileCount = 0;
  const ambientRank = new Map<string, number>();
  let ambientCount = 0;
  for (const entry of spatial.fixtures) {
    const fixture = fixtureById.get(entry.fixtureId);
    if (fixture === undefined) continue;
    if (isMobile(fixture)) {
      mobileRank.set(fixture.id, mobileCount);
      mobileCount += 1;
    }
    if (isAmbient(fixture)) {
      ambientRank.set(fixture.id, ambientCount);
      ambientCount += 1;
    }
  }
  // Un look tient la phrase : il décide à la fois de l'effet d'ambiance et de
  // la figure de mouvement, pour que la salle ne dérive pas sur deux rythmes
  // différents. Le fondu d'entrée mélange le look précédent et le courant.
  const look = lookForFrame(input.frame);
  // Rôle de couleur du cue courant (#274). Sans partition, le directeur garde
  // son comportement historique. Avec partition, l'accent n'est posé qu'à
  // l'ouverture d'un cue fort, jamais en permanence.
  const cueColor = input.frame.cue === undefined ? null : cueColorAt(input.frame.cue, input.frame.t);
  const cueWhite =
    cueColor === "blanc" ? cueWhitePulse(input.frame, input.settings) : 0;
  // Plusieurs appareils : la primitive spatiale du look module chaque dimmer
  // selon sa position réelle. Un appareil seul n'en reçoit aucune.
  const spatialColorDevices = singleFixture
    ? []
    : spatialDevicesForEffect(spatial, input.patch, "couleur");
  const spatialColorDirectives = singleFixture
    ? new Map<string, SpatialDirective>()
    : spatialDirectives({
        primitive: SPATIAL_PRIMITIVE_BY_LOOK[look.current.name] ?? "tous",
        devices: spatialColorDevices,
        beatIndex: input.frame.beatIndex,
        beatPhase: input.frame.beatPhase,
        cycleBeats: TUNING.ambientPatternBeats,
      });
  const soloLook = singleFixture ? soloLookForFrame(input.frame) : null;
  // Un cue porte une intention commune : le compilateur la décline en plan par
  // appareil (mono, duo, troupe) avec les budgets et capacités de chacun.
  const compiled =
    input.cuePlan !== undefined
      ? input.cuePlan
      : input.frame.cue === undefined
        ? null
        : compileCue(input.frame.cue, {
            patch: input.patch,
            beatIndex: input.frame.beatIndex,
            beatPhase: input.frame.beatPhase,
            beatPeriodSec: beatPeriodSec(input.frame),
            time: input.frame.t,
            seed: input.frame.seed,
            reduced: input.settings.reduced || input.frame.reduced === true,
          });
  const compiledById =
    compiled === null
      ? null
      : new Map(compiled.devices.map((device) => [device.fixtureId, device]));
  const contrast = blendContrast(look.previous.contrast, look.current.contrast, look.mix);
  const screen = input.patch.screen;
  const kick = doubleKickFor(input.frame);
  const arc = lightArc(input.frame, input.settings.reduced || input.frame.reduced === true);
  const strobe = strobeFor(input.frame, input.settings, rig.mode);
  const negativeSpace = negativeSpaceFor(input.frame, input.settings.reduced);
  const negativeFactor = clamp01(
    1 - (1 - negativeSpace.factor) * contrast.negative,
  );
  // Le retrait planifié garde une part du dimmer, mais éteint les accents et
  // les flashs ordinaires : l'impact qui suit n'en ressort que mieux.
  const cueKeep =
    1 - plannedDuckDepth(input.frame, input.settings.reduced);
  const soloRank = soloSourceRank(
    input.frame,
    soloArc(arc, contrast.solo),
    input.settings.reduced,
    ambientCount,
  );

  fixtures.forEach((fixture) => {
    const ambient = isAmbient(fixture);
    // Chaque appareil reçoit ses accents : un appareil d'accent n'a pas le même
    // budget qu'un appareil d'ambiance, même si la frame est commune.
    const accents = accentsFor(input.frame, input.settings, ambient);
    const side = fixtureSide(fixture.placement.position.x);
    // En solo, le seul appareil reçoit tous les kicks : un côté vide ne doit
    // pas le priver de la moitié des frappes.
    const onKick = rig.mode === "solo" ? kick.active : kickApplies(kick, side);
    const onStrobe =
      strobe.active && (strobe.side === 0 || side === 0 || side === strobe.side);
    const devicePlan = compiledById?.get(fixture.id) ?? null;
    const planWash = devicePlan?.layers.wash ?? null;
    const planMovement = devicePlan?.layers.movement ?? null;
    const planAccent = devicePlan?.layers.accent ?? null;
    const planStrobe = devicePlan?.layers.strobe ?? null;
    const hardwareStrobe =
      canApply(fixture, "strobe") && (planStrobe === null || planStrobe.hardware);
    const flashCap = cueFlashCap(input.frame);
    const strobeCap = cueStrobeCap(input.frame);
    const accentWeight =
      planAccent === null
        ? 1
        : !planAccent.active || flashCap <= 0
          ? 0
          : clamp01(planAccent.level / flashCap);
    const planWhite = planAccent === null ? true : planAccent.active && planAccent.white;
    const accentAllowed =
      planAccent !== null
        ? planAccent.active && planAccent.color !== "theme"
        : cueColor === null || cueColor === "accent";
    const strobeWeight =
      planStrobe === null
        ? 1
        : !planStrobe.active || strobeCap <= 0
          ? 0
          : clamp01(planStrobe.intensity / strobeCap);
    const planFrequency =
      planStrobe !== null && planStrobe.active ? planStrobe.frequencyHz : 0;
    const onStrobeWithPlan =
      onStrobe && (planStrobe === null || planStrobe.active);
    // Un appareil qui sait strober reçoit sa fréquence sur le canal dédié ; les
    // autres sont hachés sur leur niveau, dimmer ou couleur, sinon ils ne
    // pourraient pas claquer.
    const strobeLevel = strobe.blackout
      ? 0
      : strobe.intensity *
        (hardwareStrobe ? 1 : strobe.gate) *
        sortie *
        strobeCap *
        strobeWeight;
    // Sans master dimmer, la couleur est la seule porte de sortie : le shutter
    // logiciel doit la découper, sinon un PAR RGBW reste blanc en continu.
    const dimmerSlot = findChannel(fixture, "dimmer");
    // La chorégraphie de drop coupe la salle puis la blanchit : le strobe et les
    // autres accents se taisent pendant ces deux phases, sinon deux effets se
    // disputeraient la même frame.
    const dropSilence = dropChoreo.phase === "noir" || dropChoreo.phase === "blanc";
    const whiteSlot = findChannel(fixture, "blanc");
    // Contrepoint du couple fixe/mobile : un appareil mène la phrase et l'autre
    // répond, y compris pendant les strobes pour que les deux ne clignotent
    // pas en phase. Facteur multiplicatif, nul hors du couple exact.
    const pair = isPair ? pairCounterpoint(input.frame, fixture) : null;
    const pairGain = pair === null ? 1 : pair.dimmerGain;
    // En phase accent du drop du couple, les deux appareils partent du thème :
    // le voyage de teinte porte l'accent, le contrepoint ne doit pas coller le
    // répondeur à l'accent avant le voyage (branches strobe et ambiance).
    const pairDropTheme = isPair && dropChoreo.phase === "accent";

    if (veilleuseActive) {
      // Mode veilleuse : lumière fixe dans la teinte affichée, sans flash, sans
      // accent et sans hachage de strobe logiciel. Le canal strobe matériel est
      // laissé à zéro plus bas par la garde de sortie.
      if (canApply(fixture, "couleur")) {
        writeColor(
          univers,
          fixture,
          screenHue,
          clamp01(input.frame.palette.saturation),
          0.5,
          veilleuse,
          0,
        );
      }
      writeChannel(univers, dimmerSlot, Math.round(255 * veilleuse));
    } else if (isPair && dropSilence) {
      // Le noir et le blinder du couple passent avant la distinction
      // ambiance/accent : les deux appareils s'éteignent au creux, seul le fixe
      // porte le blanc, même si le mobile est déclaré en accent.
      const blinder = dropChoreo.phase === "blanc" ? dropChoreo.white : 0;
      const level =
        (isMobile(fixture) ? 0 : blinder * TUNING.pairDropBlinderLevel) * sortie;
      if (canApply(fixture, "couleur")) {
        if (level > 0) {
          writeBlinderColor(univers, fixture, level);
        } else {
          writeColor(univers, fixture, 0, 0, 0, 0);
        }
      }
      writeChannel(univers, dimmerSlot, Math.round(255 * level));
    } else if (ambient) {
      if (dropSilence) {
        const blinder = dropChoreo.phase === "blanc" ? dropChoreo.white : 0;
        // En couple, le fixe porte seul le blinder blanc : le mobile s'efface
        // le temps du creux et de l'éclat, puis reprend sa visée sans saut.
        const level =
          (isPair
            ? isMobile(fixture)
              ? 0
              : blinder * TUNING.pairDropBlinderLevel
            : blinder) * sortie;
        if (canApply(fixture, "couleur")) {
          if (level > 0) {
            // L'impact est un blinder : tous les canaux à fond donnent le
            // maximum de lumière sur le mur, pas le seul canal blanc.
            writeBlinderColor(univers, fixture, level);
          } else {
            writeColor(univers, fixture, 0, 0, 0, 0);
          }
        }
        writeChannel(univers, dimmerSlot, Math.round(255 * level));
      } else if (onStrobeWithPlan) {
        // Après le blanc, le strobe de drop reprend sur la teinte choisie par la
        // signature : accent, thème ou bicolore. Le blanc reste rare et bref.
        const accentMix = dropChoreo.phase === "accent" ? dropChoreo.hueMix : 0;
        // La pointe blanche de seconde moitié (mono uniquement, dropChoreo est
        // nul hors singleFixture) prend le pas sur l'excursion de teinte ce
        // temps-là : un seul effet par frame, jamais le blanc et la teinte.
        const requestedWhite =
          strobe.color === "blanc" && (accentMix <= 0 || dropChoreo.whiteSpike);
        const pairMobile = isPair && isMobile(fixture);
        const pairFixed = isPair && !isMobile(fixture);
        // Dans le couple, le fixe garde son blanc pour les kicks et
        // contretemps : son strobe claque en couleur. Le mobile reçoit un
        // strobe blanc dosé par la graine et l'intensité, pour contenir le
        // blanc global sans priver la salle de son éclat.
        const pairWhiteStrobe =
          requestedWhite &&
          pairMobile &&
          hash01(input.frame.seed, input.frame.scene.index, input.frame.beatIndex + 10103) <
            TUNING.pairWhiteStrobeChance;
        const white = isPair
          ? pairFixed
            ? false
            : pairWhiteStrobe
          : requestedWhite;
        const localStrobeLevel =
          isPair && pairMobile && white
            ? strobeLevel * TUNING.pairWhiteStrobeScale
            : strobeLevel;
        const baseHue =
          white
            ? 0
            : dropChoreo.color === "theme"
              ? input.frame.palette.hue
              : screenHue;
        let hue =
          accentMix > 0 ? mixHue(baseHue, input.frame.palette.accent, accentMix) : baseHue;
        if (pair !== null && pair.hueAccent > 0 && !pairDropTheme && accentAllowed) {
          hue = mixHue(hue, input.frame.palette.accent, pair.hueAccent);
        }
        // Le contrepoint module aussi le niveau du strobe, après la dose
        // blanche du mobile : le répondeur s'efface un peu, le meneur pousse,
        // sans changer la fréquence.
        const pairStrobeLevel = clamp01(localStrobeLevel * pairGain);
        // Avec un master dimmer, la couleur reste pleine et le dimmer porte le
        // shutter. Sans lui, la couleur porte les deux : on l'écrit au niveau
        // du strobe pour que les extinctions soient réelles.
        const colorLevel = dimmerSlot === undefined ? pairStrobeLevel : sortie > 0 ? 1 : 0;
        if (canApply(fixture, "couleur")) {
          if (white) {
            // Même règle que pour un accent : sans canal W, blanchir exige
            // d'allumer les trois composantes.
            writeAccentColor(univers, fixture, colorLevel);
          } else {
            writeColor(
              univers,
              fixture,
              hue,
              clamp01(input.frame.palette.saturation),
              0.72,
              colorLevel,
            );
          }
        }
        writeChannel(univers, dimmerSlot, Math.round(255 * pairStrobeLevel));
      } else {
        const base = clamp01(input.frame.intensity / TUNING.intensityScale);
        const energy = clamp01(input.frame.energy);
        const chorus = clamp01(input.frame.chorus ?? 0);
        // Une source unique est le seul fond de la salle : son plancher monte au
        // lieu de descendre, sinon la pièce reste noire entre deux frappes.
        const floorScale = singleFixture
          ? TUNING.singleFloorScale
          : isPair
            ? isMobile(fixture)
              ? TUNING.pairMobileFloorScale
              : TUNING.pairFloorScale
            : 1;
        const floor = ambientFloor(arc.excitement) * floorScale;
        const spatialDirective = spatialColorDirectives.get(fixture.id);
        const positionRatio = clamp01(
          fixture.placement.position.x / input.patch.room.width + 0.5,
        );
        const ambientInput = {
          frame: input.frame,
          hue: screenHue,
          positionRatio,
          solo: singleFixture,
        };
        // Un seul appareil joue le vocabulaire solo : les motifs multi-appareils
        // (chenillard décalé, opposition de côtés) n'ont plus de sens et
        // dégénéreraient en variations de dimmer.
        const ambient =
          planWash !== null
            ? planWash.solo
              ? soloAmbientLook({
                  frame: input.frame,
                  hue: screenHue,
                  pattern: planWash.pattern as SoloAmbientPattern,
                })
              : ambientLook({
                  ...ambientInput,
                  pattern: planWash.pattern as AmbientPattern,
                })
            : soloLook !== null
              ? soloLook.mix >= 1 || soloLook.previous.name === soloLook.current.name
                ? soloAmbientLook({
                    frame: input.frame,
                    hue: screenHue,
                    pattern: soloLook.current.name,
                  })
                : mixAmbientLook(
                    soloAmbientLook({
                      frame: input.frame,
                      hue: screenHue,
                      pattern: soloLook.previous.name,
                    }),
                    soloAmbientLook({
                      frame: input.frame,
                      hue: screenHue,
                      pattern: soloLook.current.name,
                    }),
                    soloLook.mix,
                  )
              : look.mix >= 1 || look.previous.ambient === look.current.ambient
                ? ambientLook({ ...ambientInput, pattern: look.current.ambient })
                : mixAmbientLook(
                    ambientLook({ ...ambientInput, pattern: look.previous.ambient }),
                    ambientLook({ ...ambientInput, pattern: look.current.ambient }),
                    look.mix,
                  );

        // Même à faible énergie l'appareil reste visible, puis l'énergie prend
        // le relais et le refrain ajoute sa couche : trois termes qui ne s'annulent pas.
        let dimmer01 = clamp01(
          base * (floor + TUNING.dimmerGain * energy) + TUNING.chorusBoost * chorus,
        ) * ambient.dimmerScale;
        const washWeight =
          planWash !== null
            ? clamp01(planWash.weight)
            : spatialDirective !== undefined
              ? clamp01(spatialDirective.weight)
              : null;
        if (washWeight !== null) {
          const depth = TUNING.spatialPrimitiveDepth;
          dimmer01 *= 1 - depth * (1 - washWeight);
        }
        if (planWash !== null) {
          dimmer01 *= 0.5 + 0.5 * clamp01(planWash.level);
        }
        let lightness = clamp01(
          TUNING.baseLightness + TUNING.lightnessGain * base + ambient.lightnessDelta,
        );
        const saturation = clamp01(ambient.saturation);
        // La salle suit l'écran : une seule teinte de référence, celle de la
        // palette de la scène. L'accent de l'écran ne s'ajoute qu'avec plusieurs
        // appareils, sur un côté, jamais sur les deux.
        let hue = ambient.hue;
        // Pendant le drop du couple, les deux appareils partent du thème : le
        // voyage de teinte et le strobe coloré portent l'accent, sans qu'un côté
        // reste collé à l'accent toute la section, ni que le répondeur du
        // contrepoint prenne l'accent trop tôt.
        if (pair !== null) {
          // Le répondeur prend l'accent de palette pendant que le meneur
          // garde la teinte de section ; les rôles s'échangent à la phrase.
          if (pair.hueAccent > 0 && !pairDropTheme && accentAllowed) {
            hue = mixHue(hue, input.frame.palette.accent, pair.hueAccent);
          }
        } else {
          const sideAccent = pairDropTheme
            ? 0
            : accentWeightFor(look, singleFixture, fixture, accentAllowed);
          if (sideAccent > 0) {
            hue = mixHue(hue, input.frame.palette.accent, sideAccent);
          }
        }

        // Sur un impact, la teinte d'accent marque le coup une demi-seconde,
        // même en solo : c'est le seul moment où une seconde couleur prend sens
        // avec un seul appareil.
        const impactHue = envelopeAt(input.frame.dropAge, {
          attackSec: TUNING.envelopeAttackSec,
          decaySec: TUNING.accentHueDecaySec,
        });
        const themeDrop =
          dropChoreo.phase === "accent" && dropChoreo.color === "theme";
        const accentMix =
          themeDrop || !accentAllowed
            ? 0
            : TUNING.accentHueDepth * clamp01(input.frame.drop) * clamp01(impactHue);
        if (accentMix > 0) {
          hue = mixHue(hue, input.frame.palette.accent, accentMix);
        }
        // L'afterglow de drop tient sa teinte puis s'efface vers la palette.
        // Mélange mono uniquement : hueMix ne vient que de dropChoreo, nul hors
        // singleFixture. En seconde moitié, hueMix porte l'excursion vers
        // l'accent même pour une signature thème (voir drop.ts) : la cible est
        // donc toujours l'accent, le thème reste le point de départ et de retour.
        if (dropChoreo.phase === "accent" && dropChoreo.hueMix > 0) {
          hue = mixHue(hue, input.frame.palette.accent, dropChoreo.hueMix);
        }
        // L'afterglow ajoute une nappe qui décroît sur la durée réelle de la
        // section : l'impact retombe progressivement au lieu de couper net.
        if (dropChoreo.glow > 0) {
          dimmer01 = clamp01(
            dimmer01 + dropChoreo.glow * TUNING.dropAfterglowGain,
          );
        }

        // Le directeur suit le fondu de scène : une transition de la projection
        // ne laisse pas le DMX changer de couleur d'un coup.
        dimmer01 *= 0.35 + 0.65 * clamp01(input.frame.alpha);

        // Kick doublé : le côté qui frappe prend un flash de niveau, l'autre
        // reste dans son ambiance. La teinte ne change pas : un flash de couleur
        // à chaque temps ferait clignoter la salle.
        if (onKick) {
          const kickGain = singleFixture ? TUNING.singleKickGain : TUNING.doubleKickColorGain;
          dimmer01 = clamp01(dimmer01 + kick.strength * kickGain);
          lightness = clamp01(lightness + kick.strength * TUNING.doubleKickLightness);
        }

        // Une source unique doit battre avec le morceau : le niveau respire sur
        // le temps au lieu de rester posé entre deux frappes.
        if (singleFixture && Number.isFinite(input.frame.beatAge)) {
          const pump = envelopeAt(input.frame.beatAge, {
            attackSec: 0,
            decaySec: TUNING.singlePumpDecaySec,
          });
          dimmer01 *= 1 - TUNING.singlePumpDepth * (1 - pump);
        }

        // Espace négatif : un creux court autour d'un impact ou d'une scène qui
        // vient de changer, et une seule source pendant les moments calmes. Le
        // dimmer passe ensuite par la courbe gamma, pour que les bas niveaux
        // paraissent vraiment bas au lieu de laver la salle.
        const rank = ambientRank.get(fixture.id) ?? 0;
        if (soloRank >= 0 && rank !== soloRank) dimmer01 *= TUNING.soloSourceDuck;
        // L'afterglow du drop ajoute une nappe qui décroît sur toute la section,
        // sous les flashes et les strobes qui gardent leur punch.
        const afterglow = dropChoreo.glow * TUNING.dropAfterglowGain;
        const preGamma = clamp01(dimmer01 * negativeFactor + afterglow);
        if (singleFixture) {
          // Présence d'une source unique : l'appareil est toute la lumière de
          // la salle, le gamma partagé ne doit donc pas écraser l'intro au
          // noir. On compresse les bas niveaux avant le gamma et on pose un
          // plancher qui suit l'excitation, sans jamais combler un creux
          // planifié : le plancher subit le même espace négatif que le niveau.
          const presenceFloor =
            (TUNING.singlePresenceFloorCalm +
              (TUNING.singlePresenceFloorFull - TUNING.singlePresenceFloorCalm) *
                clamp01(arc.excitement)) *
            negativeFactor;
          const compressed = Math.pow(preGamma, TUNING.singlePresenceCompression);
          dimmer01 = perceptualDimmer(clamp01(Math.max(compressed, presenceFloor)));
        } else if (isPair) {
          // Couple fixe + mobile : deux appareils portent la salle, mais le
          // gamma partagé écrase encore l'intro. Le fixe tient un fond continu
          // plus haut ; la tête mobile reçoit une part dosée de ce plancher
          // pour rester la source des accents. Le creux planifié passe avant
          // le plancher, comme en mono.
          const presenceFloor =
            (TUNING.pairPresenceFloorCalm +
              (TUNING.pairPresenceFloorFull - TUNING.pairPresenceFloorCalm) *
                clamp01(arc.excitement)) *
            negativeFactor *
            (isMobile(fixture) ? TUNING.pairMobilePresenceScale : 1);
          const compressed = Math.pow(preGamma, TUNING.pairCompression);
          dimmer01 = perceptualDimmer(clamp01(Math.max(compressed, presenceFloor)));
        } else {
          dimmer01 = perceptualDimmer(preGamma);
        }
        // Le facteur du couple multiplie le dimmer rendu, plancher de présence
        // et gamma compris : un relevé de plancher en amont reste atténué dans
        // la même proportion, sans être contourné par le creusement.
        if (pair !== null) {
          dimmer01 = clamp01(dimmer01 * pairGain);
        }

        // Accents de transitoires : un hat éclaircit brièvement l'appareil et une
        // caisse claire ajoute un corps plus chaud. La teinte, elle, ne bouge
        // pas : la salle reste sur la couleur de l'écran.
        lightness = clamp01(lightness + accents.body * TUNING.snareBodyLightness);
        const cold = clamp01(accents.cold);
        if (cold > 0) {
          lightness = clamp01(lightness + TUNING.hatColdLightness * cold);
        }

        // Le flash ne monte que le niveau, pas la couleur : éclaircir la teinte
        // reviendrait à délaver la palette au lieu de faire clignoter
        // l'appareil. Sans master dimmer, ce niveau passe par la couleur, sinon
        // le flash d'accent serait perdu.
        const flash =
          accents.flash *
          (singleFixture ? TUNING.singleFlashGain : 1) *
          cueKeep *
          accentWeight *
          pairGain;
        const washGate = planWash === null ? 1 : planWash.active ? 1 : 0;
        const outputLevel = clamp01(dimmer01 + flash) * sortie * washGate;

        // Le canal W sert enfin au-delà des strobes : une montée délave la
        // teinte vers un blanc froid, et certains temps forts ou kicks doublés
        // font une frappe blanche brève. Sans canal blanc, la teinte reste
        // intacte : on ne délave pas un appareil qui n'a que du RVB.
        const wash =
          isPair
            ? 0
            : whiteSlot === undefined
              ? 0
              : buildWhiteWash(input.frame, input.settings);
        const planWashWhite =
          planWash !== null &&
          planWash.color === "white" &&
          cueWhiteAllowed(input.frame) &&
          whiteSlot !== undefined
            ? clamp01(planWash.level)
            : 0;
        const beatWhite =
          singleFixture && planWhite ? accents.white * cueKeep : 0;
        const pairFixed = isPair && !isMobile(fixture);
        const pairMobile = isPair && isMobile(fixture);
        const kickWhite =
          onKick && (isPair || planWhite)
            ? isPair
              ? pairMobile
                ? 0
                : accents.kickWhite * TUNING.pairWhiteKickGain * cueKeep
              : accents.kickWhite * cueKeep
            : 0;
        // Source unique : une frappe blanche brève sur le contretemps, hors
        // strobe. Elle ne se joue que dans cette branche, jamais en multi.
        const soloWhite = singleFixture
          ? singleOffbeatWhite(input.frame, input.settings, planWhite) * cueKeep
          : 0;
        // Couple fixe + mobile : même ponctuation de contretemps, réservée au
        // fixe avec ses propres clés `pairWhite*`.
        const pairWhite =
          pairFixed
            ? pairOffbeatWhite(input.frame, input.settings, true) * cueKeep
            : 0;
        const whiteMix =
          whiteSlot === undefined
            ? 0
            : clamp01(
                Math.max(
                  wash,
                  beatWhite,
                  kickWhite,
                  cueWhite,
                  planWashWhite,
                  soloWhite,
                  pairWhite,
                ),
              );
        // Sans canal W, la même frappe passe par les trois composantes : la
        // saturation tombe le temps de la fenêtre et l'appareil blanchit. Le
        // carré resserre le résidu chromatique : un reste de saturation même
        // faible garderait une teinte marquée sur les trois canaux.
        const soloRgbWhite = whiteSlot === undefined ? soloWhite : 0;
        const pairRgbWhite =
          pairFixed && whiteSlot === undefined
            ? clamp01(Math.max(pairWhite, kickWhite))
            : 0;
        const rgbWhite = clamp01(Math.max(soloRgbWhite, pairRgbWhite));
        const effectiveSaturation = clamp01(saturation * (1 - rgbWhite) ** 2);
        if (canApply(fixture, "couleur")) {
          writeColor(
            univers,
            fixture,
            hue,
            effectiveSaturation,
            lightness,
            dimmerSlot === undefined ? outputLevel : dimmer01 * sortie,
            whiteMix,
            // Fixe RGB sans canal W du couple : la frappe blanche est
            // synthétisée sur les trois composantes, proportionnellement au
            // budget et à la décroissance de l'impulsion. Un petit pulse reste
            // donc une petite touche blanche, pas un blanc plein.
            pairRgbWhite,
          );
        }
        writeChannel(univers, dimmerSlot, Math.round(255 * outputLevel));
      }
    } else {
      // Un appareil d'accent ne tient pas l'ambiance : il attend sa frappe.
      // Blanc plein sur l'impact, bref éclat sur le temps fort, noir ensuite.
      // La couleur est écrite à pleine puissance et le dimmer porte l'enveloppe,
      // sinon un appareil RGB sans canal blanc resterait noir.
      if (onStrobeWithPlan) {
        const level =
          clamp01(Math.max(perceptualDimmer(accents.punch * cueKeep), strobeLevel)) * sortie;
        writeAccentColor(
          univers,
          fixture,
          dimmerSlot === undefined ? level : sortie > 0 ? 1 : 0,
        );
        writeChannel(univers, dimmerSlot, Math.round(255 * level));
      } else {
        let punch = planWhite
          ? clamp01(
              (accents.punch * contrast.accentWhite +
                accents.body * TUNING.snareAccentPunchGain) *
                cueKeep *
                accentWeight,
            )
          : 0;
        if (kick.active) {
          // Le côté choisi claque en blanc, l'autre s'efface pour laisser passer
          // le flash : deux kicks rapprochés font donc gauche puis droite.
          punch = onKick ? Math.max(punch, kick.strength) : punch * 0.15;
        } else if (side !== 0 && clamp01(input.frame.drop) < 0.35) {
          // Sur les temps ordinaires, les accents de l'écran se répondent en
          // ping-pong : gauche, droite, gauche. Sur un impact, les deux claquent.
          const beatSide = input.frame.beatIndex % 2 === 0 ? -1 : 1;
          if (side !== beatSide) punch *= 0.12;
        }
        const level = perceptualDimmer(clamp01(punch)) * sortie;
        if (canApply(fixture, "couleur")) {
          // Sans master dimmer, l'enveloppe de la frappe passe par la couleur.
          const colorLevel =
            dimmerSlot === undefined ? level : punch > 0 && sortie > 0 ? 1 : 0;
          if (planAccent !== null && planAccent.color !== "white") {
            const accentHue =
              planAccent.color === "theme"
                ? input.frame.palette.hue
                : input.frame.palette.accent;
            writeColor(
              univers,
              fixture,
              accentHue,
              clamp01(input.frame.palette.saturation),
              0.72,
              colorLevel,
            );
          } else {
            writeAccentColor(univers, fixture, colorLevel);
          }
        }
        writeChannel(univers, dimmerSlot, Math.round(255 * level));
      }
    }

    // Le canal strobe porte une vitesse, jamais une intensité : on écrit la
    // table calibrée d'une fréquence tenue, ou zéro quand aucun éclat n'est
    // actif. Le niveau lumineux reste porté par le dimmer ou la couleur.
    if (hardwareStrobe) {
      const activeFrequency =
        planFrequency > 0 ? planFrequency : strobe.frequencyHz;
      // Un micro-strobe d'accent garde la même vitesse tenue que le reste de
      // la phrase, même quand la couche strobe principale est au repos.
      const pulse =
        planStrobe === null && !onStrobeWithPlan && accents.accentPulse;
      const value =
        dropSilence || strobe.blackout
          ? 0
          : onStrobeWithPlan
            ? strobeChannelDmx(activeFrequency)
            : pulse
              ? strobeChannelDmx(heldStrobeFrequency(input.frame))
              : 0;
      // Pendant la sortie, plus aucun éclat : le strobe s'éteint dès la descente.
      writeChannel(
        univers,
        findChannel(fixture, "strobe"),
        sortie < 0.999 ? 0 : value,
      );
    }

    if (canApply(fixture, "mouvement")) {
      const motionActive =
        planMovement === null || planMovement.active;
      if (!motionActive) {
        // Mouvement coupé : la tête revient au centre de la zone au lieu de
        // rester sur des canaux pan/tilt jamais écrits, donc à zéro.
        writeMovement(
          univers,
          fixture,
          input.frame,
          zoneCenterPoint(input.patch.zone),
        );
      } else if (isMobile(fixture) && input.frame.cue !== undefined) {
        const rank = mobileRank.get(fixture.id) ?? 0;
        const spatialEntry = spatialById.get(fixture.id);
        const pose = mobileAim({
          patch: input.patch,
          fixture,
          frame: input.frame,
          figure: planMovement?.kind ?? look.current.movement,
          previousFigure: look.previous.movement,
          figureMix: look.mix,
          deviceIndex: rank,
          deviceCount: Math.max(1, mobileCount),
          lateral: spatialEntry?.lateral,
        });
        const screenWeight =
          input.patch.screenEnabled !== false &&
          (input.frame.scene.role === "refrain" || (input.frame.chorus ?? 0) > 0.35)
            ? 1
            : 0;
        const correction = calibrationCorrection(input.patch, fixture, screenWeight);
        writeMotorMovement(
          univers,
          fixture,
          pose.panMotorDeg,
          pose.tiltMotorDeg,
          correction,
        );
      } else {
        const rank = mobileRank.get(fixture.id) ?? 0;
        const planTarget =
          planMovement !== null
            ? spatialTargetPoint(
                zoneCenterPoint(input.patch.zone),
                planMovement.target,
                input.patch.zone.area.radius,
                input.patch.room.height,
              )
            : null;
        const pairMobile = isPair && isMobile(fixture);
        const pairTarget = pairMobile
          ? pairMovementPoint({
              position: fixture.placement.position,
              panZeroDeg: fixture.placement.orientation.panZeroDeg,
              panRangeDeg: fixture.placement.orientation.panRangeDeg,
              screen,
              beatIndex: input.frame.beatIndex,
              beatPhase: input.frame.beatPhase,
            })
          : null;
        let target: Point3;
        let screenWeight = 0;
        if (pairTarget !== null) {
          target = pairTarget;
          screenWeight = 1;
        } else {
          const solved = targetFor(
            input.patch.zone,
            screen,
            fixture,
            rank,
            mobileCount,
            spatialById.get(fixture.id),
            input.frame,
            rig.mode,
            arc,
            look,
            input.patch.room,
            input.patch.screenEnabled,
            planTarget,
          );
          target = solved.point;
          screenWeight = solved.screenWeight;
        }
        const correction = calibrationCorrection(input.patch, fixture, screenWeight);
        writeMovement(
          univers,
          fixture,
          input.frame,
          target,
          pairMobile ? TUNING.pairMoveTiltLiftDeg : 0,
          correction,
        );
      }
    }
  });

  return univers;
}

/**
 * Look courant d'une frame : lu dans le cue de la partition quand il existe,
 * sinon retiré au hachage comme avant (#271).
 */
function lookForFrame(frame: FrameState): LookState {
  const cue = frame.cue;
  if (cue === undefined || cue.looks.length === 0) return lookAtFrame(frame);
  return lookAtCue(cue, frame.t, beatPeriodSec(frame));
}

/** Look solo courant de la frame, avec le même repli sans partition. */
function soloLookForFrame(frame: FrameState): SoloLookState {
  const cue = frame.cue;
  if (cue === undefined || cue.looks.length === 0) return soloLookAtFrame(frame);
  return soloLookAtCue(cue, frame.t, beatPeriodSec(frame));
}

/**
 * Point visé par un appareil.
 *
 * Un appareil mobile balaie la zone utile selon la musique ; un appareil fixe
 * n'a pas de moteur et vise le centre de la zone, ce qui sert au simulateur et
 * garde une règle unique pour tout le patch.
 *
 * Quand le refrain chante, les têtes se raccrochent au show : le faisceau monte
 * de la piste vers l'écran, porté par le poids des paroles. Le mélange évite un
 * saut au premier mot du refrain.
 */
function targetFor(
  zone: AimZone,
  screen: ProjectionScreen,
  fixture: Fixture,
  deviceIndex: number,
  deviceCount: number,
  spatial: SpatialFixture | undefined,
  frame: FrameState,
  mode: RigMode,
  arc: LightArc,
  look: LookState,
  room: Room,
  screenEnabled: boolean,
  planTarget: Point3 | null = null,
): { point: Point3; screenWeight: number } {
  // Un appareil d'accent fixe frappe une cible fixe : son éclat doit tomber au
  // même endroit à chaque impact, pas balayer la salle. Un accent mobile, lui,
  // se replace pendant qu'il est éteint (move-in-black) : le déplacement est
  // invisible entre deux frappes, et l'éclat suivant tombe dans la figure.
  if (fixture.role === "accent" && !isMobile(fixture)) {
    return { point: zoneCenterPoint(zone), screenWeight: 0 };
  }
  if (fixture.category !== "lyre" && fixture.category !== "wash-mobile") {
    return { point: zoneCenterPoint(zone), screenWeight: 0 };
  }

  const danceInput = {
    deviceIndex,
    deviceCount,
    lateral: spatial?.lateral,
    beatIndex: frame.beatIndex,
    beatPhase: frame.beatPhase,
    energy: frame.energy,
    build: frame.build,
    drop: frame.drop,
    seed: frame.seed,
    sceneIndex: frame.scene.index,
    reachScale: 0.55 + 0.45 * arc.motion,
    ceilingHeightM: room.height,
  };
  // La figure est pliée aux limites mécaniques de cet appareil avant d'être
  // traduite en angles : une cible inatteignable finirait en butée. Pendant le
  // fondu d'entrée, les deux figures sont planifiées séparément puis mélangées,
  // pour que chacune reste dans la mécanique de la tête.
  let dance: Point3;
  if (planTarget !== null) {
    dance = planTarget;
  } else {
    const limits = movementLimits(fixture, zone, frame, room.height);
    const currentPlan = planMovement(
      zone,
      { ...danceInput, figure: look.current.movement },
      limits,
    );
    const currentPoint = movementPoint(zone, {
      ...danceInput,
      figure: look.current.movement,
      amplitudeScale: currentPlan.amplitudeScale,
      cycleStretch: currentPlan.cycleStretch,
    });
    dance = currentPoint;

    // Hors transition, ou quand les deux looks partagent la même figure, le
    // calcul du look précédent serait identique : on l'évite à chaque image.
    if (look.mix < 1 && look.previous.movement !== look.current.movement) {
      const previousPlan = planMovement(
        zone,
        { ...danceInput, figure: look.previous.movement },
        limits,
      );
      const previousPoint = movementPoint(zone, {
        ...danceInput,
        figure: look.previous.movement,
        amplitudeScale: previousPlan.amplitudeScale,
        cycleStretch: previousPlan.cycleStretch,
      });
      dance = lerpPoint(previousPoint, currentPoint, look.mix);
    }
  }

  const zoneCenter = zoneCenterPoint(zone);
  const offset = {
    x: dance.x - zoneCenter.x,
    y: dance.y - zoneCenter.y,
    z: dance.z - zoneCenter.z,
  };
  const screenAim = screenAimPoint(screen, deviceIndex, deviceCount);
  const chorusBlend =
    screenEnabled ? clamp01(frame.chorus ?? 0) * TUNING.chorusShowBlend : 0;
  const withdrawal = clamp01(frame.withdrawal ?? 0);

  // La figure tourne autour d'une ancre au lieu d'être remplacée par un point
  // fixe : même quand la tête vise l'écran, elle continue sa course et ne colle
  // pas le faisceau sur le mur. Sur l'écran, le parcours est projeté dans son
  // plan (largeur orientée et hauteur) pour rester lisible.
  let screenWeight = 0;
  let motionScale = 1;

  if (mode === "solo") {
    if (arc.focus === "sol") {
      motionScale *= TUNING.soloFocusSolMotionScale;
    }
    if (arc.focus === "ecran" && screenEnabled) {
      screenWeight = Math.max(screenWeight, TUNING.soloFocusScreenAnchor);
      motionScale *= TUNING.soloFocusScreenMotionScale;
    }
  } else if (
    mode === "duo" &&
    screenEnabled &&
    arc.excitement < 0.75 &&
    arc.focus !== "ecran"
  ) {
    // Deux têtes : l'une mène, l'autre répond en tenant l'écran. Elles échangent
    // leur rôle toutes les huit pulsations, au lieu de faire le même geste.
    const leader = Math.floor(frame.beatIndex / 8) % 2;
    if (deviceIndex !== leader) {
      screenWeight = Math.max(screenWeight, 0.6);
      motionScale *= 0.5;
    }
  }

  if (chorusBlend > 0) {
    screenWeight += (1 - screenWeight) * chorusBlend;
    motionScale *= 1 - (1 - TUNING.chorusMotionScale) * chorusBlend;
  }

  // Le retrait avant un grand moment est sombre : la tête prend de l'avance et
  // se replace vers l'écran pendant cette descente, au lieu de traverser la
  // scène une fois le drop rallumé.
  if (withdrawal > 0) {
    if (screenEnabled) screenWeight += (1 - screenWeight) * withdrawal;
    motionScale *= 1 - (1 - TUNING.withdrawalMotionScale) * withdrawal;
  }

  const zoneTarget = {
    x: zoneCenter.x + offset.x * motionScale,
    y: zoneCenter.y + offset.y * motionScale,
    z: zoneCenter.z + offset.z * motionScale,
  };
  if (screenWeight <= 0) {
    return { point: clampAimPoint(zoneTarget, room), screenWeight: 0 };
  }

  const yaw = (screen.yawDeg * Math.PI) / 180;
  const right = { x: Math.cos(yaw), z: -Math.sin(yaw) };
  const lane = (screenAim.x - screen.center.x) * right.x + (screenAim.z - screen.center.z) * right.z;
  const half = Math.max(0.01, screen.width / 2);
  const lateral = clamp(
    lane +
      offset.x * motionScale * TUNING.screenMotionHorizontalScale,
    -half,
    half,
  );
  const screenTarget = {
    x: screen.center.x + right.x * lateral,
    y: screenAim.y + offset.y * motionScale,
    z: screen.center.z + right.z * lateral,
  };
  return {
    point: clampAimPoint(lerpPoint(zoneTarget, screenTarget, screenWeight), room),
    screenWeight,
  };
}

/** Garde une cible dans la salle pour ne jamais viser derrière un mur. */
function clampAimPoint(point: Point3, room: Room): Point3 {
  const halfWidth = Math.max(0, room.width / 2);
  const halfDepth = Math.max(0, room.depth / 2);
  const height = Math.max(0, room.height);
  return {
    x: Math.min(halfWidth, Math.max(-halfWidth, point.x)),
    y: Math.min(height, Math.max(0, point.y)),
    z: Math.min(halfDepth, Math.max(-halfDepth, point.z)),
  };
}

/**
 * Arc de la frame, corrigé par le biais de solo du look.
 *
 * Le module d'espace négatif garde sa règle : il ne choisit une source unique
 * que sur un arc calme. Un look peut simplement rendre ce moment plus ou moins
 * probable, et un look franchement solo impose la source unique.
 */
function soloArc(arc: LightArc, bias: number): LightArc {
  if (!Number.isFinite(bias) || bias <= 0) return { ...arc, excitement: 1 };
  if (bias >= TUNING.soloBiasForce) {
    return { ...arc, excitement: 0, focus: "sol" };
  }
  return { ...arc, excitement: clamp01(arc.excitement / bias) };
}

/**
 * Côté qui porte la teinte d'accent pendant une phrase, ou 0 si aucun.
 *
 * Une salle à un seul appareil reste mono-teinte. Avec deux appareils ou plus,
 * l'accent se pose sur un côté, et le côté change à chaque phrase : l'accent ne
 * tient donc jamais un demi-salon en permanence. Un look mono-teinte n'en pose
 * aucun, pour que la salle respire entre deux phrases colorées.
 */
function accentSideFor(
  policy: LookColorPolicy,
  phraseIndex: number,
  single: boolean,
): -1 | 0 | 1 {
  if (single || policy === "roue") return 0;
  const flip = phraseIndex % 2 === 0 ? 1 : -1;
  return (policy === "opposition" ? -flip : flip) as -1 | 1;
}

/** Poids de l'accent pour un appareil, fondu entre les deux looks. */
function accentWeightFor(
  look: LookState,
  single: boolean,
  fixture: Fixture,
  allowed = true,
): number {
  // Un cue réserve l'accent à son ouverture : hors de ce rôle, la salle reste
  // sur sa dominante, même si le look sait poser une couleur de côté.
  if (!allowed) return 0;
  // Une lampe seule ne reçoit pas d'accent de côté : son vocabulaire solo
  // (bascule) prend déjà l'accent de la palette quand la scène en joue deux.
  if (single) return 0;

  const side = fixtureSide(fixture.placement.position.x);
  if (side === 0) return 0;

  const current = accentSideFor(look.current.color, look.phraseIndex, single);
  const previous =
    look.previous === look.current
      ? current
      : accentSideFor(look.previous.color, look.phraseIndex - 1, single);
  const currentWeight = current === side ? 1 : 0;
  const previousWeight = previous === side ? 1 : 0;
  return clamp01(previousWeight * (1 - look.mix) + currentWeight * look.mix);
}

/**
 * Contraintes mécaniques de l'appareil, lues une fois par cible.
 *
 * La distance et l'écart vertical viennent de la géométrie de la salle : c'est
 * eux qui traduisent un parcours en mètres en amplitude angulaire. La course
 * utile et les vitesses viennent du patch.
 */
function movementLimits(
  fixture: Fixture,
  zone: AimZone,
  frame: FrameState,
  ceilingHeightM: number,
): MovementLimits {
  const center = zoneCenterPoint(zone);
  const position = fixture.placement.position;
  const { panZeroDeg, panRangeDeg, tiltZeroDeg, tiltRangeDeg } = fixture.placement.orientation;
  const centerAngles = aimAngles(position, center);
  const ceilingAngles = aimAngles(position, {
    x: center.x,
    y: Math.max(center.y, ceilingHeightM),
    z: center.z,
  });

  return {
    distanceM: Math.hypot(center.x - position.x, center.z - position.z),
    verticalM: center.y - position.y,
    panSpanDeg: usableSpanDeg(centerAngles.panDeg, panZeroDeg, panRangeDeg),
    tiltSpanDeg: usableSpanDeg(centerAngles.tiltDeg, tiltZeroDeg, tiltRangeDeg),
    ceilingTiltDeg: Math.abs(ceilingAngles.tiltDeg - centerAngles.tiltDeg),
    panMaxSpeedDegPerSec: TUNING.panMaxSpeedDegPerSec,
    tiltMaxSpeedDegPerSec: TUNING.tiltMaxSpeedDegPerSec,
    beatPeriodSec: beatPeriodSec(frame),
  };
}

/** Durée d'un temps, bornée pour qu'une mesure aberrante ne fige pas la figure. */
function beatPeriodSec(frame: FrameState): number {
  const gap = frame.beatGapAverage ?? frame.beatGap ?? TUNING.movementDefaultBeatSec;
  if (!Number.isFinite(gap)) return TUNING.movementDefaultBeatSec;
  return clamp(gap, TUNING.movementMinBeatSec, TUNING.movementMaxBeatSec);
}

/**
 * Point de l'écran visé par une tête.
 *
 * Plusieurs têtes se répartissent sur la largeur réelle de l'écran, dans son
 * orientation. Une seule tête vise le centre.
 */
function screenAimPoint(
  screen: ProjectionScreen,
  deviceIndex: number,
  deviceCount: number,
): Point3 {
  const count = Math.max(1, deviceCount);
  const lane = count === 1 ? 0 : (deviceIndex / (count - 1)) * 2 - 1;
  const yaw = (screen.yawDeg * Math.PI) / 180;
  // `right` suit la largeur de l'écran : à 0°, il va vers +x, comme le pan.
  const offset = (lane * screen.width * TUNING.showSpreadRatio) / 2;
  return {
    x: screen.center.x + Math.cos(yaw) * offset,
    y: screen.center.y,
    z: screen.center.z - Math.sin(yaw) * offset,
  };
}

/** Interpolation linéaire entre deux points 3D, sans modifier les entrées. */
function lerpPoint(from: Point3, to: Point3, ratio: number): Point3 {
  const t = clamp01(ratio);
  return {
    x: from.x + (to.x - from.x) * t,
    y: from.y + (to.y - from.y) * t,
    z: from.z + (to.z - from.z) * t,
  };
}

/**
 * Contrepoint d'un couple fixe + mobile : qui mène la phrase, qui répond.
 *
 * Les rôles s'échangent à chaque phrase musicale (`phraseIndex`) et se
 * creusent sur les accents du temps (`beatAge`) et de l'impact (`dropAge`).
 * Le meneur garde la teinte de la section, le répondeur prend l'accent de la
 * même palette et baisse de `pairDipDepth` au sommet de l'accent. Fonction pure
 * de la frame et de l'identité fixe/mobile de l'appareil, sans aléa.
 */
function pairCounterpoint(
  frame: FrameState,
  fixture: Fixture,
): { dimmerGain: number; hueAccent: number } {
  const rawPhrase =
    frame.phraseIndex !== undefined && Number.isFinite(frame.phraseIndex)
      ? frame.phraseIndex
      : (Number.isFinite(frame.beatIndex) ? frame.beatIndex : 0) / TUNING.lookPhraseBeats;
  const phrase = Math.floor(rawPhrase);
  const mobileLeads = (((phrase % 2) + 2) % 2) === 0;
  const leads = isMobile(fixture) === mobileLeads;
  const beat = envelopeAt(frame.beatAge, {
    attackSec: TUNING.pairBeatAttackSec,
    decaySec: TUNING.pairBeatDecaySec,
  });
  const drop = envelopeAt(frame.dropAge, {
    attackSec: TUNING.pairDropAttackSec,
    decaySec: TUNING.pairDropDecaySec,
  });
  const pulse = clamp01(Math.max(beat, drop));
  if (!leads) {
    const dip =
      TUNING.pairPhraseDip + (TUNING.pairDipDepth - TUNING.pairPhraseDip) * pulse;
    return { dimmerGain: clamp01(1 - dip), hueAccent: TUNING.pairHueAccentMix };
  }
  const lift =
    TUNING.pairPhraseLift + (TUNING.pairLeadLift - TUNING.pairPhraseLift) * pulse;
  return { dimmerGain: 1 + lift, hueAccent: 0 };
}

/** Accents lumineux d'une frame : flash de dimmer et accents de couleur. */
interface Accents {
  /** Vrai quand un impact ou un temps fort ouvre le micro-strobe d'accent. */
  accentPulse: boolean;
  /** Flash ajouté au dimmer d'un appareil d'ambiance. */
  flash: number;
  /** Blanc d'accent d'un appareil dédié, 0..1. */
  punch: number;
  /** Poids du virage vers un blanc froid sur une attaque aiguë, 0..1. */
  cold: number;
  /** Enveloppe de corps d'une caisse claire, 0..1. */
  body: number;
  /** Part de blanc d'une frappe de temps fort, 0..1. */
  white: number;
  /** Part de blanc d'une frappe de kick doublé, 0..1. */
  kickWhite: number;
}

/**
 * Traduit l'âge d'un impact et d'un temps fort en accents.
 *
 * Le budget de flashs règle les accents, pas le canal strobe matériel : celui-ci
 * ne reçoit qu'une fréquence tenue par la couche strobe, ou zéro.
 * Le mode réduit annule les accents, sans toucher au reste de l'univers.
 *
 * Un appareil d'accent ne reçoit pas de flash d'ambiance : il est éteint au
 * repos, s'allume en blanc sur l'impact et claque un micro-strobe sur les temps
 * forts. Son blanc ne dépend pas du curseur de flashs : couper les flashs ne
 * doit pas rendre l'appareil muet, seulement calmer le strobe.
 */
function accentsFor(frame: FrameState, settings: RenderSettings, ambient: boolean): Accents {
  if (settings.reduced) {
    return { accentPulse: false, flash: 0, punch: 0, white: 0, kickWhite: 0, cold: 0, body: 0 };
  }

  // 1.5 est le maximum du réglage : à 1.5 on ouvre tout le budget, à 0 rien.
  const budget = clamp01(settings.flashes / 1.5);
  // Plafonds du cue courant (#272) : la partition peut calmer les flashs et le
  // strobe sans toucher au reste de l'univers.
  const flashCap = cueFlashCap(frame);
  const strobeCap = cueStrobeCap(frame);
  const whiteAllowed = cueWhiteAllowed(frame);
  // Les transitoires fournis par la frame sont plus précis que l'ancien niveau
  // de bande : un hat est une attaque, pas une moyenne d'aigus.
  const hatTick = transientValue(frame.hat, frame.hatAge, TUNING.hatTickDecaySec);
  const snareBody = transientValue(frame.snare, frame.snareAge, TUNING.snareBodyDecaySec);
  const flashImpact = envelopeAt(frame.dropAge, {
    attackSec: 0,
    decaySec: TUNING.dropFlashDecaySec,
  });
  const flashBeat = envelopeAt(frame.beatAge, {
    attackSec: 0,
    decaySec: TUNING.beatFlashDecaySec,
  });
  const dropPunch = envelopeAt(frame.dropAge, {
    attackSec: TUNING.envelopeAttackSec,
    decaySec: TUNING.accentDropDecaySec,
  });
  // Frappe blanche brève sur le canal W : elle ne sort qu'à certains temps
  // forts, tirés par la graine, pour ne pas blanchir la salle à chaque
  // pulsation. Un kick doublé est retenu par nature : c'est un coup, pas un
  // temps ordinaire. Sans ce canal, l'appareil ne peut pas blanchir.
  const beatWhite = envelopeAt(frame.beatAge, {
    attackSec: 0,
    decaySec: TUNING.whiteBeatWindowSec,
  });
  const rhythm = rhythmHitAt(frame);
  const chosenBeat =
    rhythm !== null
      ? rhythm.active
      : hash01(frame.seed, frame.scene.index, frame.beatIndex + 811) < TUNING.whiteBeatChance;
  const white =
    chosenBeat && whiteAllowed
      ? clamp01(frame.beat) * beatWhite * TUNING.whiteBeatGain * budget * flashCap
      : 0;
  const doublé = doubleKickFor(frame);
  const kickWhite = whiteAllowed
    ? clamp01(doublé.strength * beatWhite * TUNING.whiteKickGain * budget * flashCap)
    : 0;
  const impact = envelopeAt(frame.dropAge, {
    attackSec: 0,
    decaySec: TUNING.accentPulseDropWindowSec,
  });
  const tempsFort = envelopeAt(frame.beatAge, {
    attackSec: 0,
    decaySec: TUNING.accentPulseBeatWindowSec,
  });
  const accentPulse =
    budget > 0 &&
    strobeCap > 0 &&
    (impact > TUNING.accentPulseFloor || tempsFort > TUNING.accentPulseFloor);

  if (!ambient) {
    const punch = clamp01(
      clamp01(frame.drop) * dropPunch * TUNING.accentDropGain +
        clamp01(frame.beat) * TUNING.accentBeatGain,
    );
    return {
      accentPulse,
      flash: 0,
      punch,
      white: 0,
      kickWhite: 0,
      cold: 0,
      body: clamp01(snareBody * budget),
    };
  }

  return {
    accentPulse,
    flash: clamp01(
      budget *
        flashCap *
        (TUNING.dropFlashGain * flashImpact +
          TUNING.beatFlashGain * flashBeat +
          TUNING.hatTickGain * hatTick +
          TUNING.snareBodyGain * snareBody),
    ),
    punch: 0,
    white: clamp01(white),
    kickWhite,
    cold: clamp01(hatTick * budget * TUNING.hatColdGain),
    body: clamp01(snareBody * budget),
  };
}

/**
 * Enveloppe d'un transitoire, bornée par son âge quand il est fourni.
 *
 * Une attaque absente ou non finie vaut zéro : une vieille frame sans
 * information de hat ne doit pas allumer un tick de politesse.
 */
function transientValue(
  envelope: number | undefined,
  age: number | undefined,
  decaySec: number,
): number {
  if (envelope === undefined || !Number.isFinite(envelope)) return 0;
  const level = clamp01(envelope);
  if (age === undefined || !Number.isFinite(age)) return level;
  return level * envelopeAt(age, { attackSec: 0, decaySec });
}

/**
 * Pointe de blanc d'une montée, 0..1.
 *
 * Le canal W reste une ponctuation : au sommet de la montée, seuls des temps
 * forts brefs délave la teinte, puis la couleur revient. Le mode réduit et un
 * budget nul l'annulent, comme les autres flashes.
 */
function buildWhiteWash(frame: FrameState, settings: RenderSettings): number {
  if (settings.reduced) return 0;
  // Le budget de flashs règle aussi le délavage : à zéro, la salle garde sa
  // teinte et seule la palette bouge.
  const budget = clamp01(settings.flashes / 1.5);
  if (budget <= 0) return 0;
  if (!cueWhiteAllowed(frame)) return 0;
  const rise = smoothstep(TUNING.buildWhiteStart, 1, frame.build);
  if (rise <= 0 || !Number.isFinite(frame.beatAge)) return 0;
  const pulse = envelopeAt(frame.beatAge, {
    attackSec: 0,
    decaySec: TUNING.buildWhiteBeatSec,
  });
  return TUNING.buildWhiteDepth * budget * cueFlashCap(frame) * rise * pulse;
}

/**
 * Frappe blanche brève sur le contretemps, pour une source unique.
 *
 * Hors strobe, le blanc ne pesait presque rien : l'appareil seul réservait
 * son canal W aux éclats de strobe. Cette ponctuation suit le temps musical,
 * choisit ses temps par hachage de la graine et reste éteinte en mode réduit,
 * sans budget de flashs, sous l'énergie minimale et presque toujours pendant
 * un drop. Le retrait planifié (`cueKeep`) est appliqué par l'appelant.
 */
function singleOffbeatWhite(
  frame: FrameState,
  settings: RenderSettings,
  allowed: boolean,
): number {
  if (!allowed || settings.reduced || frame.reduced === true) return 0;
  if (!cueWhiteAllowed(frame)) return 0;
  const budget = clamp01(settings.flashes / 1.5);
  const flashCap = cueFlashCap(frame);
  if (budget <= 0 || flashCap <= 0) return 0;
  if (!Number.isFinite(frame.beatAge) || !Number.isFinite(frame.beatIndex)) return 0;
  if (clamp01(frame.energy) < TUNING.singleWhiteMinEnergy) return 0;
  if (hash01(frame.seed, frame.scene.index, frame.beatIndex + 7919) >= TUNING.singleWhiteChance) {
    return 0;
  }
  const period = beatPeriodSec(frame);
  const age = ((frame.beatAge % period) + period) % period;
  const offbeat = TUNING.singleWhiteOffbeatRatio * period;
  const pulse = envelopeAt(Math.abs(age - offbeat), {
    attackSec: TUNING.singleWhiteHoldSec,
    decaySec: TUNING.singleWhiteWindowSec,
  });
  if (pulse <= 0) return 0;
  const dropScale = frame.scene.role === "drop" ? TUNING.singleWhiteDropScale : 1;
  const buildScale =
    1 - clamp01(frame.build) * (1 - TUNING.singleWhiteBuildScale);
  return clamp01(TUNING.singleWhiteDepth * budget * flashCap * dropScale * buildScale * pulse);
}

/**
 * Frappe blanche brève sur le contretemps, pour le couple fixe + mobile.
 *
 * Réservée au fixe : il ponctue sur une fraction des temps tirée par la
 * graine, hors strobe, et s'efface en mode réduit, sous l'énergie minimale,
 * pendant un drop ou au sommet d'une montée. Le mobile, lui, garde son blanc
 * pour le strobe dosé. Les clés `pairWhite*` restent distinctes du mono.
 */
function pairOffbeatWhite(
  frame: FrameState,
  settings: RenderSettings,
  allowed: boolean,
): number {
  if (!allowed || settings.reduced || frame.reduced === true) return 0;
  if (!cueWhiteAllowed(frame)) return 0;
  const budget = clamp01(settings.flashes / 1.5);
  const flashCap = cueFlashCap(frame);
  if (budget <= 0 || flashCap <= 0) return 0;
  if (!Number.isFinite(frame.beatAge) || !Number.isFinite(frame.beatIndex)) return 0;
  if (clamp01(frame.energy) < TUNING.pairWhiteMinEnergy) return 0;
  if (hash01(frame.seed, frame.scene.index, frame.beatIndex + 9973) >= TUNING.pairWhiteChance) {
    return 0;
  }
  const period = beatPeriodSec(frame);
  const age = ((frame.beatAge % period) + period) % period;
  const offbeat = TUNING.pairWhiteOffbeatRatio * period;
  const pulse = envelopeAt(Math.abs(age - offbeat), {
    attackSec: TUNING.pairWhiteHoldSec,
    decaySec: TUNING.pairWhiteWindowSec,
  });
  if (pulse <= 0) return 0;
  const dropScale = frame.scene.role === "drop" ? TUNING.pairWhiteDropScale : 1;
  const buildScale = 1 - clamp01(frame.build) * (1 - TUNING.pairWhiteBuildScale);
  return clamp01(TUNING.pairWhiteDepth * budget * flashCap * dropScale * buildScale * pulse);
}

/**
 * Blanc ponctuel d'un impact majeur (#274).
 *
 * Le cue ne porte le rôle `blanc` que sur une courte ouverture : l'enveloppe
 * retombe ensuite et la dominante reprend. Un budget de flashs nul ou le mode
 * réduit éteignent cette ponctuation.
 */
function cueWhitePulse(frame: FrameState, settings: RenderSettings): number {
  if (settings.reduced) return 0;
  const cue = frame.cue;
  if (cue === undefined || cue.colors === undefined) return 0;
  if (!cueWhiteAllowed(frame)) return 0;
  const flashCap = cueFlashCap(frame);
  if (flashCap <= 0) return 0;
  const step = cue.colors.find(
    (candidate) => candidate.role === "blanc" && frame.t >= candidate.start && frame.t < candidate.end,
  );
  if (step === undefined) return 0;
  const budget = clamp01(settings.flashes / 1.5);
  if (budget <= 0) return 0;
  const age = Math.max(0, frame.t - step.start);
  return (
    TUNING.cueWhiteGain *
    budget *
    flashCap *
    envelopeAt(age, { attackSec: 0, decaySec: TUNING.cueWhiteDecaySec })
  );
}

/** Interpolation douce entre deux bornes, pour éviter un seuil visible. */
function smoothstep(edge0: number, edge1: number, value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (edge1 <= edge0) return value >= edge1 ? 1 : 0;
  const ratio = clamp01((value - edge0) / (edge1 - edge0));
  return ratio * ratio * (3 - 2 * ratio);
}

/**
 * Blanc d'impact : tous les canaux de couleur à fond, y compris le W.
 *
 * Un PAR RGBW poussé sur le seul canal W est plus maigre qu'un mélange des
 * quatre diodes. Pour l'éclat d'impact, on ouvre tout ce que l'appareil a.
 */
function writeBlinderColor(univers: Uint8Array, fixture: Fixture, level: number): void {
  const rouge = findChannel(fixture, "rouge");
  const vert = findChannel(fixture, "vert");
  const bleu = findChannel(fixture, "bleu");
  const blanc = findChannel(fixture, "blanc");
  if (rouge === undefined && vert === undefined && bleu === undefined && blanc === undefined) {
    writeAccentColor(univers, fixture, level);
    return;
  }

  const full = Math.round(255 * clamp01(level));
  writeChannel(univers, rouge, full);
  writeChannel(univers, vert, full);
  writeChannel(univers, bleu, full);
  writeChannel(univers, blanc, full);
}

/**
 * Blanc d'un appareil d'accent, écrit à pleine puissance.
 *
 * Un appareil RGB sans canal blanc ne peut pas blanchir par le canal W : il
 * faut allumer les trois composantes. Sans ce cas, une tête RGB restait noire
 * en accent, même dimmer ouvert.
 */
function writeAccentColor(univers: Uint8Array, fixture: Fixture, level: number): void {
  const rouge = findChannel(fixture, "rouge");
  const vert = findChannel(fixture, "vert");
  const bleu = findChannel(fixture, "bleu");
  const blanc = findChannel(fixture, "blanc");
  const full = Math.round(255 * clamp01(level));

  if (rouge !== undefined || vert !== undefined || bleu !== undefined) {
    if (blanc !== undefined) {
      writeChannel(univers, rouge, 0);
      writeChannel(univers, vert, 0);
      writeChannel(univers, bleu, 0);
      writeChannel(univers, blanc, full);
      return;
    }
    writeChannel(univers, rouge, full);
    writeChannel(univers, vert, full);
    writeChannel(univers, bleu, full);
    return;
  }

  if (blanc !== undefined) {
    writeChannel(univers, blanc, full);
    return;
  }

  // Roue de couleurs seule : on prend le cran le plus proche du blanc logique.
  writeColor(univers, fixture, 0, 0, 1, clamp01(level));
}

/** Teinte appliquée par la palette, puis projetée sur le matériel de l'appareil. */
function writeColor(
  univers: Uint8Array,
  fixture: Fixture,
  hue: number,
  saturation: number,
  lightness: number,
  dimmer01: number,
  whiteness = 0,
  rgbWhiteness = 0,
): void {
  const rouge = findChannel(fixture, "rouge");
  const vert = findChannel(fixture, "vert");
  const bleu = findChannel(fixture, "bleu");
  const blanc = findChannel(fixture, "blanc");

  // Un mélange RVB l'emporte sur la roue : c'est la manière la plus fine de
  // suivre la palette. Le canal blanc ne reçoit que la part achromatique du
  // mélange, jamais une couleur saturée, donc une lyre à roue et segment blanc
  // garde sa roue tant qu'elle n'a pas de canaux RVB.
  if (rouge !== undefined || vert !== undefined || bleu !== undefined) {
    // Seul un appareil à canal W peut être délavé par le canal blanc : sur un
    // appareil RVB, la part blanche est fondue vers les trois composantes au
    // prorata de la frappe, sans lui faire sauter son niveau.
    const color = hslToRgbw(
      hue,
      clamp01(saturation),
      lightness,
      blanc === undefined ? 0 : whiteness,
    );
    const rgbWhite = blanc === undefined ? clamp01(rgbWhiteness) : 0;
    const r = color.r + (255 - color.r) * rgbWhite;
    const g = color.g + (255 - color.g) * rgbWhite;
    const b = color.b + (255 - color.b) * rgbWhite;
    writeChannel(univers, rouge, Math.round(r * dimmer01));
    writeChannel(univers, vert, Math.round(g * dimmer01));
    writeChannel(univers, bleu, Math.round(b * dimmer01));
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
  extraTiltLiftDeg = 0,
  correction: AxisCorrection | null = null,
): void {
  const { panDeg, tiltDeg } = aimAngles(fixture.placement.position, target);

  // Le tilt ne suit pas la zone : il lève les faisceaux pendant une montée et
  // les abaisse à l'impact, pour que le corps suive la musique. La tête mobile
  // du couple reçoit une levée supplémentaire pour amplifier le build.
  const tiltCible =
    tiltDeg +
    (TUNING.tiltLiftDeg + extraTiltLiftDeg) * clamp01(frame.build) -
    TUNING.tiltDropDeg * clamp01(frame.drop);

  const { panRangeDeg, tiltRangeDeg, panZeroDeg, tiltZeroDeg } = fixture.placement.orientation;
  const { pan: invertPan, tilt: invertTilt } = fixture.placement.invert;

  // Un relevé de calibrage décale la sortie DMX de l'axe 8 bits, après les
  // conversions d'orientation et de canal : il remplace le calcul géométrique
  // pour le centre et l'écran sans toucher aux zéros du patch.
  const panFine = findChannel(fixture, "pan-fin");
  const tiltFine = findChannel(fixture, "tilt-fin");
  const panSlot = findChannel(fixture, "pan");
  const tiltSlot = findChannel(fixture, "tilt");
  if (
    correction !== null &&
    panFine === undefined &&
    tiltFine === undefined &&
    panSlot !== undefined &&
    tiltSlot !== undefined
  ) {
    const panBase = axisDmxForAngle(fixture, "pan", panDeg);
    const tiltBase = axisDmxForAngle(fixture, "tilt", tiltCible);
    writeRaw(
      univers,
      panSlot,
      applyAxisDelta(panBase, correction.pan, panRangeDeg >= 360),
    );
    writeRaw(univers, tiltSlot, applyAxisDelta(tiltBase, correction.tilt, false));
    return;
  }

  writeAxis(univers, fixture, "pan", panDeg, panZeroDeg, panRangeDeg, invertPan);
  writeAxis(univers, fixture, "tilt", tiltCible, tiltZeroDeg, tiltRangeDeg, invertTilt);
}

/**
 * Écrit une pose moteur déjà résolue en coordonnées continues.
 *
 * Le chemin chorégraphié raisonne en coordonnée moteur pour ne pas sauter au
 * zéro du pan à chaque traversée : l'encodage moteur conserve le tour choisi.
 */
function writeMotorMovement(
  univers: Uint8Array,
  fixture: Fixture,
  panMotorDeg: number,
  tiltMotorDeg: number,
  correction: AxisCorrection | null = null,
): void {
  const { panRangeDeg, tiltRangeDeg, panZeroDeg, tiltZeroDeg } = fixture.placement.orientation;
  const { pan: invertPan, tilt: invertTilt } = fixture.placement.invert;
  writeMotorAxis(univers, fixture, "pan", panMotorDeg, panZeroDeg, panRangeDeg, invertPan);
  writeMotorAxis(univers, fixture, "tilt", tiltMotorDeg, tiltZeroDeg, tiltRangeDeg, invertTilt);

  const panFine = findChannel(fixture, "pan-fin");
  const tiltFine = findChannel(fixture, "tilt-fin");
  const panSlot = findChannel(fixture, "pan");
  const tiltSlot = findChannel(fixture, "tilt");
  if (
    correction === null ||
    panFine !== undefined ||
    tiltFine !== undefined ||
    panSlot === undefined ||
    tiltSlot === undefined
  ) {
    return;
  }
  const panBase = univers[panSlot.address - 1] ?? 0;
  const tiltBase = univers[tiltSlot.address - 1] ?? 0;
  writeRaw(univers, panSlot, applyAxisDelta(panBase, correction.pan, panRangeDeg >= 360));
  writeRaw(univers, tiltSlot, applyAxisDelta(tiltBase, correction.tilt, false));
}

function writeMotorAxis(
  univers: Uint8Array,
  fixture: Fixture,
  axis: "pan" | "tilt",
  deg: number,
  zeroDeg: number,
  rangeDeg: number,
  invert: boolean,
): void {
  const coarse = findChannel(fixture, axis);
  if (coarse === undefined) return;

  const fine = findChannel(fixture, axis === "pan" ? "pan-fin" : "tilt-fin");
  if (fine === undefined) {
    writeChannel(univers, coarse, motorDegreesToDmx(deg, zeroDeg, rangeDeg, invert));
    return;
  }

  const pair = motorDegreesToDmx16(deg, zeroDeg, rangeDeg, invert);
  writeRaw(univers, coarse, pair.coarse);
  writeRaw(univers, fine, pair.fine);
}

/**
 * Écrit un axe mécanique, en 16 bits quand l'appareil expose un canal fin.
 *
 * Le gros canal seul découpe la course en 256 pas : sur un mur, le faisceau
 * avance par sauts visibles. Les deux octets forment une seule valeur, donc les
 * bornes de canal ne s'appliquent qu'à l'axe 8 bits : réduire un seul des deux
 * décalerait le couple.
 */
function writeAxis(
  univers: Uint8Array,
  fixture: Fixture,
  axis: "pan" | "tilt",
  deg: number,
  zeroDeg: number,
  rangeDeg: number,
  invert: boolean,
): void {
  const coarse = findChannel(fixture, axis);
  if (coarse === undefined) return;

  const fine = findChannel(fixture, axis === "pan" ? "pan-fin" : "tilt-fin");
  if (fine === undefined) {
    writeChannel(univers, coarse, degreesToDmx(deg, zeroDeg, rangeDeg, invert));
    return;
  }

  const pair = degreesToDmx16(deg, zeroDeg, rangeDeg, invert);
  writeRaw(univers, coarse, pair.coarse);
  writeRaw(univers, fine, pair.fine);
}

/** Écrit un octet sans mise à l'échelle : le couple 16 bits reste cohérent. */
function writeRaw(univers: Uint8Array, slot: ChannelSlot, value: number): void {
  univers[slot.address - 1] = clamp(Math.round(value), 0, 255);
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
