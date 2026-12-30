import { describe, expect, test } from "bun:test";

import {
  strobeChannelDmx,
  strobeCalibrationFor,
  strobeDmxFrequencyHz,
} from "../../src/core/dmx/strobe";
import { instantiateTemplate, TEMPLATES } from "../../src/core/dmx/templates";
import { strobeEnsembleUniverse } from "../../src/dmx/strobe-tool";

function template(id: string) {
  const found = TEMPLATES.find((entry) => entry.id === id);
  if (found === undefined) throw new Error(`gabarit absent : ${id}`);
  return found;
}

describe("trame de test groupée wash + lyre", () => {
  test("chaque appareil reçoit sa propre valeur strobe dans la même trame", () => {
    const par = instantiateTemplate(template("par-rgb-strobe-5ch"), 1, "par");
    const lyre = instantiateTemplate(template("lyre-spot-13ch"), 17, "lyre");
    const washDmx = strobeChannelDmx(12, strobeCalibrationFor(par.category));
    const lyreDmx = strobeChannelDmx(12, strobeCalibrationFor(lyre.category));
    const universe = strobeEnsembleUniverse([
      { fixture: par, strobeValue: washDmx },
      { fixture: lyre, strobeValue: lyreDmx },
    ]);
    const strobeAddress = (fixture: typeof par) =>
      fixture.channels.find((channel) => channel.fn === "strobe")!.address;
    const dimmerAddress = (fixture: typeof par) =>
      fixture.channels.find((channel) => channel.fn === "dimmer")!.address;
    expect(universe[strobeAddress(par) - 1]).toBe(washDmx);
    expect(universe[strobeAddress(lyre) - 1]).toBe(lyreDmx);
    expect(universe[dimmerAddress(par) - 1]).toBe(255);
    expect(universe[dimmerAddress(lyre) - 1]).toBe(255);
    expect(strobeDmxFrequencyHz(washDmx, strobeCalibrationFor(par.category))).toBeCloseTo(12, 0);
    expect(strobeDmxFrequencyHz(lyreDmx, strobeCalibrationFor(lyre.category))).toBeCloseTo(12, 0);
  });

  test("au-delà de 13,9 Hz la lyre plafonne pendant que le wash continue", () => {
    const par = instantiateTemplate(template("par-rgb-strobe-5ch"), 1, "par");
    const lyre = instantiateTemplate(template("lyre-spot-13ch"), 17, "lyre");
    const washDmx = strobeChannelDmx(18, strobeCalibrationFor(par.category));
    const lyreDmx = strobeChannelDmx(18, strobeCalibrationFor(lyre.category));
    expect(lyreDmx).toBe(255);
    expect(strobeDmxFrequencyHz(lyreDmx, strobeCalibrationFor(lyre.category))).toBeLessThan(14);
    expect(strobeDmxFrequencyHz(washDmx, strobeCalibrationFor(par.category))).toBeCloseTo(18, 1);
  });
});
