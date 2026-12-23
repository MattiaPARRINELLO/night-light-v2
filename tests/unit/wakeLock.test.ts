import { afterEach, describe, expect, test } from "bun:test";

const originalDocument = globalThis.document;
const originalNavigator = (globalThis as { navigator?: unknown }).navigator;
const originalWindow = (globalThis as { window?: unknown }).window;
const originalSetTimeout = globalThis.setTimeout;

type Listener = () => void;

afterEach(() => {
  globalThis.setTimeout = originalSetTimeout;
  Object.defineProperty(globalThis, "document", {
    value: originalDocument,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "navigator", {
    value: originalNavigator,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "window", {
    value: originalWindow,
    configurable: true,
    writable: true,
  });
});

describe("Wake Lock", () => {
  test("redemande le verrou au release puis périodiquement si visible", async () => {
    const { installWakeLock, releaseWakeLock } = await import("../../src/browser/wakeLock");
    const timeouts: Array<{ callback: Listener; delay: number }> = [];
    const intervals: Listener[] = [];
    let requests = 0;
    const sentinels: Array<{ listeners: Listener[]; release: () => Promise<void> }> = [];
    Object.defineProperty(globalThis, "document", {
      value: {
        visibilityState: "visible",
        addEventListener: () => undefined,
      },
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "navigator", {
      value: {
        wakeLock: {
          request: async () => {
            requests += 1;
            const sentinel = {
              listeners: [] as Listener[],
              addEventListener: (_type: string, listener: Listener) => {
                sentinel.listeners.push(listener);
              },
              release: () => Promise.resolve(),
            };
            sentinels.push(sentinel);
            return sentinel;
          },
        },
      },
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "window", {
      value: {
        addEventListener: () => undefined,
        setTimeout: (callback: Listener, delay: number) => {
          timeouts.push({ callback, delay });
          return timeouts.length;
        },
        clearTimeout: () => undefined,
        setInterval: (callback: Listener) => {
          intervals.push(callback);
          return intervals.length;
        },
        clearInterval: () => undefined,
      },
      configurable: true,
      writable: true,
    });
    globalThis.setTimeout = ((_: never, delay: number) => {
      // Les timers du module passent par window ; on garde un fallback immédiat ici.
      return delay;
    }) as unknown as typeof setTimeout;

    installWakeLock();
    await new Promise((resolve) => originalSetTimeout(resolve, 0));
    expect(requests).toBe(1);
    expect(intervals.length).toBe(1);

    sentinels[0]!.listeners.forEach((listener) => listener());
    expect(timeouts.length).toBe(1);
    expect(timeouts[0]!.delay).toBe(1000);
    timeouts[0]!.callback();
    await new Promise((resolve) => originalSetTimeout(resolve, 0));
    expect(requests).toBe(2);

    sentinels[1]!.listeners.forEach((listener) => listener());
    intervals[0]!();
    await new Promise((resolve) => originalSetTimeout(resolve, 0));
    expect(requests).toBe(3);
    releaseWakeLock();
  });
});
