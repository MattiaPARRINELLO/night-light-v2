import { afterEach, describe, expect, test } from "bun:test";

import { AudioEngine } from "../../src/browser/audio";

const originalFetch = globalThis.fetch;
const originalDocument = (globalThis as { document?: unknown }).document;

function installFakeDocument(): Record<string, unknown> {
  const element: Record<string, unknown> = {
    preload: "",
    volume: 0,
    style: {},
    src: "",
    paused: true,
    currentTime: 0,
    duration: Number.NaN,
    error: null,
    readyState: 0,
    setAttribute: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    removeAttribute: (name: string) => {
      if (name === "src") element.src = "";
    },
    pause: () => {
      element.paused = true;
    },
    load: () => undefined,
    play: () => Promise.resolve(),
  };
  Object.defineProperty(globalThis, "document", {
    value: {
      createElement: () => element,
      body: { append: () => undefined },
    },
    configurable: true,
    writable: true,
  });
  return element;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  Object.defineProperty(globalThis, "document", {
    value: originalDocument,
    configurable: true,
    writable: true,
  });
});

describe("AudioEngine", () => {
  test("prepare signale un job expiré sur 404", async () => {
    installFakeDocument();
    globalThis.fetch = (async () => new Response("", { status: 404 })) as unknown as typeof fetch;
    const engine = new AudioEngine();
    expect(await engine.prepare("/api/jobs/old/audio")).toBe("expired");
    engine.dispose();
  });

  test("stop vide l'URL courante et coupe la piste", async () => {
    const element = installFakeDocument();
    globalThis.fetch = (async () =>
      new Response(new Blob(["son"]), { status: 200 })) as unknown as typeof fetch;
    const engine = new AudioEngine();
    expect(await engine.prepare("/api/jobs/new/audio")).toBe("ok");
    await engine.loadResilient("/api/jobs/new/audio");
    expect(engine.sourceUrl).toBe("/api/jobs/new/audio");
    engine.stop();
    expect(engine.sourceUrl).toBeNull();
    expect(element.src).toBe("");
  });
});
