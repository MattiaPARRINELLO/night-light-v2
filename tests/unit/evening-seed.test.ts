import { describe, expect, test } from "bun:test";

import { installControl } from "../../src/browser/app-control";
import { EVENING_SEED_MAX, normalizeEveningSeed } from "../../src/core/show";
import { DEFAULT_SETTINGS, type RenderSettings } from "../../src/types";

describe("normalisation de la graine de soirée (#281)", () => {
  test("normalise les valeurs finies et laisse le mode par défaut sans graine", () => {
    expect(normalizeEveningSeed(undefined)).toBeUndefined();
    expect(normalizeEveningSeed(null)).toBeUndefined();
    expect(normalizeEveningSeed(Number.NaN)).toBeUndefined();
    expect(normalizeEveningSeed(Number.POSITIVE_INFINITY)).toBeUndefined();
    expect(normalizeEveningSeed(-3)).toBe(0);
    expect(normalizeEveningSeed(12.6)).toBe(13);
    expect(normalizeEveningSeed(1e20)).toBe(EVENING_SEED_MAX);
  });
});

describe("réglage de graine de soirée dans le pont de contrôle", () => {
  test("eveningSeed null supprime le champ et recharge le plan", () => {
    const prototype: Record<string, unknown> = {};
    installControl({ prototype } as never);
    const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
    const originalInput = Object.getOwnPropertyDescriptor(globalThis, "HTMLInputElement");
    Object.defineProperty(globalThis, "document", {
      value: { getElementById: () => null },
      configurable: true,
    });
    Object.defineProperty(globalThis, "HTMLInputElement", {
      value: class HTMLInputElement {},
      configurable: true,
    });
    try {
      const settings: RenderSettings = { ...DEFAULT_SETTINGS, eveningSeed: 42 };
      let refreshed = 0;
      const app = Object.assign(Object.create(prototype), {
        settings,
        flashSlider: 0.9,
        noflash: false,
        transitionMode: "crossfade",
        syncFlashes: () => undefined,
        refreshPlan: () => {
          refreshed += 1;
        },
      }) as {
        applySettings: (patch: Record<string, unknown>) => void;
        settings: RenderSettings;
      };

      app.applySettings({ eveningSeed: null });
      expect(Object.prototype.hasOwnProperty.call(app.settings, "eveningSeed")).toBe(false);
      expect(refreshed).toBe(1);

      app.applySettings({ eveningSeed: 12.6 });
      expect(app.settings.eveningSeed).toBe(13);
      expect(refreshed).toBe(2);
    } finally {
      if (originalDocument === undefined) delete (globalThis as { document?: unknown }).document;
      else Object.defineProperty(globalThis, "document", originalDocument);
      if (originalInput === undefined) {
        delete (globalThis as { HTMLInputElement?: unknown }).HTMLInputElement;
      } else {
        Object.defineProperty(globalThis, "HTMLInputElement", originalInput);
      }
    }
  });
});
