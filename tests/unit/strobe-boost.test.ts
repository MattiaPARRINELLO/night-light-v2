import { describe, expect, it } from "bun:test";
import {
  FLASH_CEILING,
  STROBE_BOOST_DEFAULT_SEC,
  STROBE_BOOST_LEVEL,
  STROBE_BOOST_MAX_SEC,
  clampBoostDuration,
  clampFlashes,
  effectiveFlashes,
  startStrobeBoost,
  strobeBoostActive,
  type DashboardCommand,
  type StrobeBoostState,
} from "../../src/shared/control";

const base = { noflash: false, reduced: false };

describe("boost de strobe", () => {
  it("écrête une valeur de flashs dans la plage du rendu", () => {
    expect(clampFlashes(0.9)).toBe(0.9);
    expect(clampFlashes(-2)).toBe(0);
    expect(clampFlashes(3)).toBe(FLASH_CEILING);
    expect(clampFlashes(Number.NaN)).toBe(0);
    expect(clampFlashes(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it("borne la durée de sécurité", () => {
    expect(clampBoostDuration()).toBe(STROBE_BOOST_DEFAULT_SEC);
    expect(clampBoostDuration(Number.NaN)).toBe(STROBE_BOOST_DEFAULT_SEC);
    expect(clampBoostDuration(0)).toBe(1);
    expect(clampBoostDuration(4)).toBe(4);
    expect(clampBoostDuration(999)).toBe(STROBE_BOOST_MAX_SEC);
  });

  it("ouvre un boost daté et au plafond", () => {
    const boost = startStrobeBoost(1000, 5);
    expect(boost.until).toBe(6000);
    expect(boost.level).toBe(STROBE_BOOST_LEVEL);
  });

  it("expire tout seul à l'échéance absolue", () => {
    const boost = startStrobeBoost(1000, 5);
    expect(strobeBoostActive(boost, 5999)).toBe(true);
    expect(strobeBoostActive(boost, 6000)).toBe(false);
    expect(strobeBoostActive(null, 1000)).toBe(false);
  });

  it("relève le réglage utilisateur sans l'écraser", () => {
    const boost = startStrobeBoost(1000, 5);
    expect(effectiveFlashes(0.2, base, boost, 2000)).toBe(STROBE_BOOST_LEVEL);
  });

  it("garde une valeur déjà plus haute que le boost", () => {
    const boost: StrobeBoostState = { until: 9000, level: 0.8 };
    expect(effectiveFlashes(1.2, base, boost, 2000)).toBe(1.2);
  });

  it("restaure exactement le réglage utilisateur après l'échéance", () => {
    const boost = startStrobeBoost(1000, 5);
    expect(effectiveFlashes(0.9, base, boost, 5999)).toBe(STROBE_BOOST_LEVEL);
    expect(effectiveFlashes(0.9, base, boost, 6000)).toBe(0.9);
    expect(effectiveFlashes(0.9, base, null, 2000)).toBe(0.9);
  });

  it("sans flashs gagne toujours, boost compris", () => {
    const boost = startStrobeBoost(1000, 5);
    expect(effectiveFlashes(0.9, { noflash: true, reduced: false }, boost, 2000)).toBe(0);
    expect(effectiveFlashes(0.9, { noflash: true, reduced: false }, null, 2000)).toBe(0);
  });

  it("le mode réduit ignore le boost", () => {
    const boost = startStrobeBoost(1000, 5);
    expect(effectiveFlashes(0.4, { noflash: false, reduced: true }, boost, 2000)).toBe(0.4);
  });

  it("ne dépasse jamais le plafond du rendu, même avec un boost forgé", () => {
    const boost: StrobeBoostState = { until: 9000, level: 99 };
    expect(effectiveFlashes(0.9, base, boost, 2000)).toBe(FLASH_CEILING);
    expect(effectiveFlashes(99, base, null, 2000)).toBe(FLASH_CEILING);
  });

  it("la commande reste typée et versionnée", () => {
    const command: DashboardCommand = { type: "strobe-boost", active: true, durationSec: 3 };
    expect(command.type).toBe("strobe-boost");
  });
});
