/**
 * Tests de l'orientation DMX : angles pan/tilt, conversion en valeur DMX,
 * delta angulaire et lissage.
 *
 * Ces tests fixent les formules de l'issue #145. Aucun matériel n'est requis :
 * tout est du calcul pur, donc vérifiable en CI.
 */

import { describe, expect, test } from "bun:test";

import {
  aimAngles,
  aimTarget,
  angularDeltaDeg,
  degreesToDmx,
  degreesToDmx16,
  dmxToDegrees,
  dmxToDegrees16,
  leadAngleDeg,
  leadCoordinateDeg,
  limitAngleStep,
  smoothMotorAxis,
  limitCoordinateStep,
  limitStep,
  motorDegreesToDmx,
  motorDegreesToDmx16,
  offsetAngleDeg,
  smoothAngle,
  smoothCoordinate,
  tiltOffsetAngleDeg,
  usableSpanDeg,
  type DmxPair,
} from "../../src/core/dmx/aim";

describe("aimAngles", () => {
  test("vise droit devant depuis un appareil reculé", () => {
    const angles = aimAngles({ x: 0, y: 2, z: -5 }, { x: 0, y: 1.5, z: 0 });
    expect(angles.panDeg).toBe(0);
    expect(angles.tiltDeg).toBeCloseTo(-5.71, 2);
  });

  test("vise à droite quand la cible est sur +x", () => {
    const angles = aimAngles({ x: -5, y: 2, z: 0 }, { x: 0, y: 2, z: 0 });
    expect(angles.panDeg).toBeCloseTo(90, 6);
  });

  test("renvoie zéro pour deux points confondus", () => {
    expect(aimAngles({ x: 1, y: 2, z: 3 }, { x: 1, y: 2, z: 3 })).toEqual({
      panDeg: 0,
      tiltDeg: 0,
    });
  });

  test("normalise le pan dans [-180, 180)", () => {
    const angles = aimAngles({ x: 0, y: 2, z: 1 }, { x: 0, y: 2, z: 0 });
    expect(angles.panDeg).toBeGreaterThanOrEqual(-180);
    expect(angles.panDeg).toBeLessThan(180);
  });
});

// Les courses de 540° utilisées dans ces tests sont un cas optionnel de
// matériel 540° ; la salle réelle et le défaut du projet sont à 360°.
describe("degreesToDmx", () => {
  test("mappe le zéro mécanique sur 0", () => {
    expect(degreesToDmx(0, 0, 540, false)).toBe(0);
  });

  test("ramène un angle négatif dans le tour au lieu de le borner à zéro", () => {
    // -90° et 270° sont la même direction physique : avec une course de 540°,
    // viser à gauche du zéro doit atteindre le moteur, pas le bloquer sur place.
    expect(degreesToDmx(-90, 0, 540, false)).toBe(degreesToDmx(270, 0, 540, false));
    expect(degreesToDmx(-90, 0, 540, false)).toBeGreaterThan(0);
  });

  test("un tour complet revient au même angle", () => {
    expect(degreesToDmx(360, 0, 540, false)).toBe(0);
    expect(degreesToDmx(540, 0, 540, false)).toBe(degreesToDmx(180, 0, 540, false));
  });

  test("inverse la valeur quand demandé", () => {
    expect(degreesToDmx(0, 0, 540, true)).toBe(255);
  });

  test("borne quand la course est plus courte qu'un tour", () => {
    expect(degreesToDmx(-30, 0, 180, false)).toBe(0);
    expect(degreesToDmx(900, 0, 180, false)).toBe(255);
  });

  test("refuse une amplitude nulle ou négative", () => {
    expect(() => degreesToDmx(0, 0, 0, false)).toThrow("rangeDeg");
    expect(() => degreesToDmx(0, 0, -10, false)).toThrow("rangeDeg");
  });
});

describe("dmxToDegrees", () => {
  test("inverse exactement degreesToDmx à la quantification près", () => {
    for (const deg of [-120, -30, 0, 45, 170, 250]) {
      const dmx = degreesToDmx(deg, 10, 540, false);
      const back = dmxToDegrees(dmx, 10, 540, false);

      // La direction est périodique : on compare le tour ramené.
      const expected = (((deg - 10) % 360) + 360) % 360;
      const actual = (((back - 10) % 360) + 360) % 360;
      expect(Math.abs(actual - expected)).toBeLessThan(1.5);
    }
  });

  test("applique l'inversion", () => {
    expect(dmxToDegrees(0, 0, 360, true)).toBe(360);
    expect(dmxToDegrees(255, 0, 360, true)).toBe(0);
  });
});

function pairValue(pair: DmxPair): number {
  return pair.coarse * 256 + pair.fine;
}

describe("degreesToDmx16 / dmxToDegrees16", () => {
  test("encode un couple gros/fin cohérent", () => {
    const pair = degreesToDmx16(90, 0, 360, false);

    expect(pair.coarse).toBe(64);
    expect(pair.fine).toBe(0);
    expect(pairValue(pair)).toBe(16384);
  });

  test("le canal fin apporte la précision que le 8 bits ne peut pas donner", () => {
    const before = degreesToDmx16(100, 0, 540, false);
    const after = degreesToDmx16(100.01, 0, 540, false);

    expect(pairValue(after) - pairValue(before)).toBeGreaterThanOrEqual(1);
    // Le 8 bits, lui, ne bouge pas sur un centième de degré.
    expect(degreesToDmx(100, 0, 540, false)).toBe(degreesToDmx(100.01, 0, 540, false));
  });

  test("fait l'aller-retour à la quantification près", () => {
    for (const deg of [-120, -30, 0, 45, 170, 250]) {
      const pair = degreesToDmx16(deg, 10, 540, false);
      const back = dmxToDegrees16(pair.coarse, pair.fine, 10, 540, false);

      const expected = (((deg - 10) % 360) + 360) % 360;
      const actual = (((back - 10) % 360) + 360) % 360;
      expect(Math.abs(actual - expected)).toBeLessThan(0.01);
    }
  });

  test("inverse la valeur entière, jamais les octets séparément", () => {
    const normal = degreesToDmx16(30, 10, 540, false);
    const inverse = degreesToDmx16(30, 10, 540, true);

    expect(pairValue(inverse)).toBe(65535 - pairValue(normal));
  });

  test("un tour complet revient au même couple", () => {
    expect(degreesToDmx16(360, 0, 540, false)).toEqual(degreesToDmx16(0, 0, 540, false));
  });

  test("refuse une amplitude nulle ou négative", () => {
    expect(() => degreesToDmx16(0, 0, 0, false)).toThrow("rangeDeg");
    expect(() => degreesToDmx16(0, 0, -10, false)).toThrow("rangeDeg");
  });
});

describe("leadAngleDeg", () => {
  test("avance une cible en mouvement de la constante de temps", () => {
    // 100°/s et 0,12 s de retard : viser 12° devant annule le retard.
    expect(leadAngleDeg(50, 40, 0.1, 0.12, 180)).toBeCloseTo(62, 6);
  });

  test("ne devine rien sur une cible immobile", () => {
    expect(leadAngleDeg(50, 50, 0.025, 0.12, 180)).toBe(50);
  });

  test("borne l'avance à ce que le moteur parcourt pendant tau", () => {
    // Un saut de 90° en 25 ms donne une vitesse énorme : l'avance reste la
    // distance maximale que le moteur peut couvrir en 0,12 s.
    expect(leadAngleDeg(90, 0, 0.025, 0.12, 180)).toBeCloseTo(90 + 21.6, 6);
  });

  test("prend le chemin court à travers le tour", () => {
    // De 179° à -179° : le delta court vaut +2°, donc une avance positive.
    expect(leadAngleDeg(-179, 179, 0.02, 0.1, 180)).toBeCloseTo(-169, 6);
  });

  test("sans cible précédente, ne devine rien", () => {
    expect(leadAngleDeg(50, undefined, 0.025, 0.12, 180)).toBe(50);
  });
});

describe("usableSpanDeg", () => {
  test("une course d'au moins un tour laisse tout le tour", () => {
    expect(usableSpanDeg(90, 0, 360)).toBe(360);
    expect(usableSpanDeg(-200, 0, 540)).toBe(360);
  });

  test("au centre d'une course courte, la marge est maximale", () => {
    expect(usableSpanDeg(0, -90, 180)).toBe(180);
  });

  test("près d'une butée, la marge se réduit", () => {
    expect(usableSpanDeg(-80, -90, 180)).toBe(20);
  });

  test("hors course, aucune marge", () => {
    expect(usableSpanDeg(120, -90, 180)).toBe(0);
  });

  test("une plage de tilt centrée s'étend des deux côtés du zéro", () => {
    expect(usableSpanDeg(0, 0, 180, true)).toBe(180);
    expect(usableSpanDeg(-40, 0, 180, true)).toBe(100);
    expect(usableSpanDeg(50, 0, 180, true)).toBe(80);
    expect(usableSpanDeg(100, 0, 180, true)).toBe(0);
  });
});

describe("offsetAngleDeg et tiltOffsetAngleDeg", () => {
  test("un décalage égal à la distance vaut 45°", () => {
    expect(offsetAngleDeg(1, 1)).toBeCloseTo(45, 6);
  });

  test("sans écart vertical, le tilt ne bouge pas", () => {
    expect(tiltOffsetAngleDeg(1, 4, 0)).toBe(0);
  });

  test("le tilt ne bouge que de la variation de distance", () => {
    // atan(1,5 / 3) = 26,565° et atan(1,5 / 5) = 16,699° : demi-écart 4,933°.
    expect(tiltOffsetAngleDeg(1, 4, 1.5)).toBeCloseTo(4.933, 2);
  });
});

describe("angularDeltaDeg", () => {  test("franchit le passage par 180 dans le sens court", () => {
    expect(angularDeltaDeg(170, -170)).toBe(20);
  });

  test("reste dans [-180, 180)", () => {
    expect(angularDeltaDeg(-170, 170)).toBe(-20);
    expect(angularDeltaDeg(0, 180)).toBe(-180);
  });
});

describe("smoothAngle", () => {
  test("avance sans atteindre la cible en un pas", () => {
    const next = smoothAngle(0, 90, 0.016, 0.12);
    expect(next).toBeGreaterThan(0);
    expect(next).toBeLessThan(90);
  });

  test("atteint la cible immédiatement sans constante de temps", () => {
    expect(smoothAngle(0, 90, 0.016, 0)).toBe(90);
  });

  test("donne le même résultat à 30 et 60 images par seconde", () => {
    // 0,3 s exactement : 9 pas à 30 ips, 18 pas à 60 ips.
    const tau = 0.12;

    let at30 = 0;
    for (let frame = 0; frame < 9; frame += 1) {
      at30 = smoothAngle(at30, 90, 1 / 30, tau);
    }

    let at60 = 0;
    for (let frame = 0; frame < 18; frame += 1) {
      at60 = smoothAngle(at60, 90, 1 / 60, tau);
    }

    expect(Math.abs(at60 - at30) / at30).toBeLessThan(0.01);
  });
});

describe("aimTarget", () => {
  test("vise le centre de la salle à 1,5 m", () => {
    expect(aimTarget({ width: 10, depth: 8, height: 4, trussHeight: 3.5 })).toEqual({
      x: 0,
      y: 1.5,
      z: 0,
    });
  });

  test("ne vise pas au-dessus du plafond d'une salle basse", () => {
    expect(aimTarget({ width: 6, depth: 4, height: 1.2, trussHeight: 0.7 })).toEqual({
      x: 0,
      y: 1.2,
      z: 0,
    });
  });
});

describe("limitStep", () => {
  test("borne un saut à la distance parcourue en un pas", () => {
    // 180°/s sur 180° de course valent 255 unités par seconde, donc 6,375
    // unités en 25 ms : un saut de 0 à 255 ne peut pas se faire d'un coup.
    const next = limitStep(0, 255, 180, 180, 0.025);

    expect(next).toBeCloseTo(6.375, 6);
  });

  test("laisse passer une cible déjà à portée", () => {
    expect(limitStep(10, 12, 180, 180, 0.025)).toBe(12);
  });

  test("ne dépasse jamais la cible, même en reculant", () => {
    expect(limitStep(255, 0, 180, 180, 0.025)).toBeCloseTo(248.625, 6);
    expect(limitStep(1, 0, 180, 180, 0.025)).toBe(0);
  });

  test("sans temps écoulé, la position ne bouge pas", () => {
    expect(limitStep(50, 200, 180, 180, 0)).toBe(50);
  });
});

describe("limitAngleStep", () => {
  test("borne un saut à la vitesse du moteur", () => {
    expect(limitAngleStep(0, 90, 180, 0.025)).toBeCloseTo(4.5, 6);
  });

  test("prend le chemin court à travers le tour", () => {
    // De 358° à 2°, le moteur ne doit pas traverser les 356° intermédiaires.
    expect(limitAngleStep(358, 2, 180, 0.0125)).toBeCloseTo(360.25, 6);
  });

  test("laisse passer une cible déjà à portée", () => {
    expect(limitAngleStep(10, 12, 180, 0.025)).toBe(12);
  });

  test("sans temps écoulé, la position ne bouge pas", () => {
    expect(limitAngleStep(50, 200, 180, 0)).toBe(50);
  });
});

describe("coordonnées moteur bornées", () => {
  test("encode 540° sans le ramener à 180°", () => {
    expect(motorDegreesToDmx16(540, 0, 540, false)).toEqual({ coarse: 255, fine: 255 });
    expect(dmxToDegrees16(255, 255, 0, 540, false)).toBeCloseTo(540, 6);
  });

  test("borne une coordonnée hors course sans repli de tour", () => {
    expect(motorDegreesToDmx16(720, 0, 540, false)).toEqual({ coarse: 255, fine: 255 });
    expect(motorDegreesToDmx(-10, 0, 540, false)).toBe(0);
  });

  test("lisse linéairement entre deux positions de la course", () => {
    const next = smoothCoordinate(540, 180, 0.025, 0.12);
    expect(next).toBeLessThan(540);
    expect(next).toBeGreaterThan(180);
  });

  test("borne le pas sans sauter par-dessus le tour", () => {
    const next = limitCoordinateStep(539, 180, 180, 0.025);
    expect(next).toBeCloseTo(534.5, 6);
  });

  test("garde l'avance dans les butées", () => {
    const lead = leadCoordinateDeg(400, 380, 0.025, 0.12, 180, 0, 540);
    expect(lead).toBeCloseTo(421.6, 6);
  });
});


describe("lissage moteur des courses d'un tour et plus", () => {
  const dt = 0.025;
  const tau = 0.12;
  const maxSpeed = 180;

  test("une course de 360 traverse le joint sans se bloquer sur la borne haute", () => {
    const zero = 40;
    const range = 360;
    let state = smoothMotorAxis(zero + 350, undefined, dt, tau, maxSpeed, zero, range);
    let previousMotor = state.motorDeg;
    const targets = [zero + 355, zero + 359, zero + 1, zero + 5];
    const trace: number[] = [];

    for (let frame = 0; frame < 120; frame += 1) {
      const target = targets[Math.min(targets.length - 1, Math.floor(frame / 10))]!;
      const next = smoothMotorAxis(target, state, dt, tau, maxSpeed, zero, range);
      expect(next.motorDeg).toBeGreaterThanOrEqual(zero - 1e-9);
      expect(next.motorDeg).toBeLessThanOrEqual(zero + range);
      expect(Math.abs(angularDeltaDeg(previousMotor, next.motorDeg))).toBeLessThanOrEqual(
        maxSpeed * dt + 1e-6,
      );
      expect(Math.abs(next.phaseDeg - state.phaseDeg)).toBeLessThanOrEqual(maxSpeed * dt + 1e-6);
      trace.push(next.motorDeg);
      state = next;
      previousMotor = next.motorDeg;
    }

    // Le moteur a bien dépassé la couture et rejoint la cible 5°, sans tour complet.
    expect(Math.abs(angularDeltaDeg(state.motorDeg, zero + 5))).toBeLessThan(0.5);
    expect(state.phaseDeg).toBeGreaterThan(zero + 360);
    expect(state.phaseDeg).toBeLessThan(zero + 360 + 20);
    expect(new Set(trace.map((value) => value.toFixed(1))).size).toBeGreaterThan(10);
  });

  test("une cible 16 bits à la borne haute de pan est rejointe sans saut ni repli", () => {
    const zero = 40;
    const range = 360;
    const dt = 0.025;
    const tau = 0.12;
    const maxSpeed = 180;
    let state = smoothMotorAxis(zero + 359.95, undefined, dt, tau, maxSpeed, zero, range);
    for (let frame = 0; frame < 30; frame += 1) {
      const next = smoothMotorAxis(zero + range, state, dt, tau, maxSpeed, zero, range);
      expect(next.motorDeg).toBeGreaterThanOrEqual(zero - 1e-9);
      expect(next.motorDeg).toBeLessThanOrEqual(zero + range + 1e-9);
      expect(Math.abs(next.motorDeg - state.motorDeg)).toBeLessThanOrEqual(
        maxSpeed * dt + 1e-6,
      );
      state = next;
    }
    expect(state.motorDeg).toBeGreaterThan(zero + range - 0.05);

    let fromZero = smoothMotorAxis(zero, undefined, dt, tau, maxSpeed, zero, range);
    for (let frame = 0; frame < 200; frame += 1) {
      const next = smoothMotorAxis(zero + range, fromZero, dt, tau, maxSpeed, zero, range);
      expect(Math.abs(next.motorDeg - fromZero.motorDeg)).toBeLessThanOrEqual(
        maxSpeed * dt + 1e-6,
      );
      fromZero = next;
    }
    expect(fromZero.motorDeg).toBeGreaterThan(zero + range - 0.05);
  });

  test("une course de 540 choisit l'équivalent le plus proche dans la plage", () => {
    const zero = 0;
    const range = 540;
    let state = smoothMotorAxis(350, undefined, dt, tau, maxSpeed, zero, range);
    let previousMotor = state.motorDeg;
    const targets = [359, 0, 1, 5];

    for (let frame = 0; frame < 100; frame += 1) {
      const target = targets[Math.min(targets.length - 1, Math.floor(frame / 12))]!;
      const next = smoothMotorAxis(target, state, dt, tau, maxSpeed, zero, range);
      expect(next.motorDeg).toBeGreaterThanOrEqual(zero);
      expect(next.motorDeg).toBeLessThanOrEqual(zero + range);
      expect(Math.abs(next.motorDeg - previousMotor)).toBeLessThanOrEqual(maxSpeed * dt + 1e-6);
      state = next;
      previousMotor = next.motorDeg;
    }

    // 5° est atteint par l'équivalent 365°, pas par un saut vers 5°.
    expect(Math.abs(state.motorDeg - 365)).toBeLessThan(0.5);
    expect(state.phaseDeg).toBeGreaterThan(350);
  });

  test("une course de 540 près de la borne haute redescend sans dépasser 540", () => {
    const zero = 0;
    const range = 540;
    let state = smoothMotorAxis(530, undefined, dt, tau, maxSpeed, zero, range);
    for (let frame = 0; frame < 80; frame += 1) {
      state = smoothMotorAxis(0, state, dt, tau, maxSpeed, zero, range);
      expect(state.motorDeg).toBeLessThanOrEqual(range);
      expect(state.motorDeg).toBeGreaterThanOrEqual(zero);
    }
    // Direction 0° près du haut de course : l'équivalent 360° est le plus proche.
    expect(Math.abs(state.motorDeg - 360)).toBeLessThan(0.5);
  });

  test("une course de 180 reste bornée sans repli de tour", () => {
    const zero = 10;
    const range = 180;
    let state = smoothMotorAxis(zero + 170, undefined, dt, tau, maxSpeed, zero, range);
    for (let frame = 0; frame < 80; frame += 1) {
      state = smoothMotorAxis(zero + 1, state, dt, tau, maxSpeed, zero, range);
      expect(state.motorDeg).toBeGreaterThanOrEqual(zero);
      expect(state.motorDeg).toBeLessThanOrEqual(zero + range);
    }
    expect(Math.abs(state.motorDeg - (zero + 1))).toBeLessThan(0.5);
  });
});
