/**
 * Tests du transport DMX (issue #149).
 *
 * Le transport est un simple adaptateur : on remplace le WebSocket global par
 * une doublure et l'horloge par une variable, pour vérifier le throttle, la
 * reconnexion et le blackout sans serveur ni matériel.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { DmxTransport, MANUAL_TAKEOVER_CLOSE_CODE, REPLACED_CLOSE_CODE } from "../../src/core/dmx/transport";
import type { TransportConfig } from "../../src/core/dmx/types";

const CONFIG: TransportConfig = { protocol: "open-dmx", device: "/dev/ttyUSB0" };

class FakeSocket {
  static instances: FakeSocket[] = [];

  readyState = 0;
  binaryType = "blob";
  sent: Array<string | Uint8Array> = [];
  failSend = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }

  send(data: string | Uint8Array): void {
    if (this.failSend) throw new Error("socket cassé");
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  receive(data: unknown): void {
    this.onmessage?.({ data });
  }

  drop(code = 1000): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

const OriginalWebSocket = globalThis.WebSocket;

let clock = 0;

function frame(value: number): Uint8Array {
  return new Uint8Array(512).fill(value);
}

function lastSent(socket: FakeSocket): string | Uint8Array | undefined {
  return socket.sent[socket.sent.length - 1];
}

/** Connecte un transport et ouvre son unique socket. */
function connectOpen(): { transport: DmxTransport; socket: FakeSocket } {
  const transport = new DmxTransport({ now: () => clock, url: "ws://test/ws/dmx" });
  transport.connect(CONFIG);
  const socket = FakeSocket.instances[FakeSocket.instances.length - 1]!;
  socket.open();
  socket.sent = [];
  return { transport, socket };
}

beforeEach(() => {
  clock = 0;
  FakeSocket.instances = [];
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
});

afterEach(() => {
  globalThis.WebSocket = OriginalWebSocket;
});

describe("DmxTransport", () => {
  test("deux envois en 10 ms ne produisent qu'une trame", () => {
    const { transport, socket } = connectOpen();

    clock = 0;
    transport.send(frame(1));
    clock = 10;
    transport.send(frame(2));

    expect(socket.sent).toHaveLength(1);
    expect(lastSent(socket)).toEqual(frame(1));
    transport.close();
  });

  test("la trame ignorée par le throttle part au tick suivant", () => {
    const { transport, socket } = connectOpen();

    clock = 0;
    transport.send(frame(1));
    clock = 10;
    transport.send(frame(2));
    clock = 30;
    transport.send(frame(2));

    expect(socket.sent).toHaveLength(2);
    expect(lastSent(socket)).toEqual(frame(2));
    transport.close();
  });

  test("la période du throttle est bien 25 ms", () => {
    const { transport, socket } = connectOpen();

    clock = 0;
    transport.send(frame(1));
    clock = 24;
    transport.send(frame(2));
    expect(socket.sent).toHaveLength(1);

    clock = 25;
    transport.send(frame(3));
    expect(socket.sent).toHaveLength(2);
    expect(lastSent(socket)).toEqual(frame(3));
    transport.close();
  });

  test("une trame de mauvaise taille est ignorée sans lever", () => {
    const { transport, socket } = connectOpen();

    for (const size of [0, 1, 100, 511, 513, 1024, 2048]) {
      expect(() => transport.send(new Uint8Array(size).fill(9))).not.toThrow();
    }
    expect(socket.sent).toHaveLength(0);
    expect(transport.status.error).toBe("");
    transport.close();
  });

  test("une trame de mauvaise taille ne remplace pas la dernière trame valide", () => {
    const { transport, socket } = connectOpen();

    clock = 0;
    transport.send(frame(7));
    clock = 100;
    transport.send(new Uint8Array(511).fill(9));

    expect(socket.sent).toHaveLength(1);
    expect(lastSent(socket)).toEqual(frame(7));
    transport.close();
  });

  test("une coupure WebSocket relance la connexion et renvoie configure", async () => {
    const { transport, socket } = connectOpen();

    transport.send(frame(3));
    socket.drop();

    // Recul initial de 500 ms avant la nouvelle tentative.
    await new Promise((resolve) => setTimeout(resolve, 650));

    expect(FakeSocket.instances).toHaveLength(2);
    const reconnected = FakeSocket.instances[1]!;
    reconnected.open();

    expect(reconnected.sent[0]).toBe(
      JSON.stringify({
        type: "configure",
        protocol: "open-dmx",
        device: "/dev/ttyUSB0",
        source: "show",
        channels: 512,
      }),
    );
    // La dernière trame est rejouée : la salle retrouve son état sans attendre.
    expect(reconnected.sent[1]).toEqual(frame(3));
    transport.close();
  });

  test("un client remplacé ne se reconnecte pas", () => {
    const { transport, socket } = connectOpen();

    socket.drop(REPLACED_CLOSE_CODE);

    expect(FakeSocket.instances).toHaveLength(1);
    expect(transport.status.connected).toBe(false);
    expect(transport.status.error).toBe("remplacé par un autre pilote");
    transport.close();
  });

  test("la page de test se déclare comme telle dans configure", () => {
    const transport = new DmxTransport({
      now: () => clock,
      url: "ws://test/ws/dmx",
      source: "test",
    });
    transport.connect(CONFIG);
    const socket = FakeSocket.instances[FakeSocket.instances.length - 1]!;
    socket.open();

    expect(socket.sent[0]).toBe(
      JSON.stringify({
        type: "configure",
        protocol: "open-dmx",
        device: "/dev/ttyUSB0",
        source: "test",
        channels: 512,
      }),
    );
    transport.close();
  });

  test("une console se déclare comme telle dans configure", () => {
    const transport = new DmxTransport({
      now: () => clock,
      url: "ws://test/ws/dmx",
      source: "manual",
    });
    transport.connect(CONFIG);
    const socket = FakeSocket.instances[FakeSocket.instances.length - 1]!;
    socket.open();

    expect(socket.sent[0]).toBe(
      JSON.stringify({
        type: "configure",
        protocol: "open-dmx",
        device: "/dev/ttyUSB0",
        source: "manual",
        channels: 512,
      }),
    );
    transport.close();
  });

  test("un show délogé par une console revient après un délai lent", () => {
    const pending: Array<{ handler: () => void; delay: number }> = [];
    const originalSetTimeout = globalThis.setTimeout;
    const originalClearTimeout = globalThis.clearTimeout;
    globalThis.setTimeout = ((handler: () => void, delay = 0) => {
      pending.push({ handler, delay });
      return pending.length;
    }) as unknown as typeof setTimeout;
    globalThis.clearTimeout = (() => {}) as unknown as typeof clearTimeout;

    try {
      const { transport, socket } = connectOpen();

      socket.drop(MANUAL_TAKEOVER_CLOSE_CODE);

      // La salle n'est plus au show, mais le show garde l'intention de revenir.
      expect(transport.status.error).toBe("contrôleur manuel aux commandes");
      expect(pending).toHaveLength(1);
      expect(pending[0]!.delay).toBeGreaterThanOrEqual(2000);

      pending[0]!.handler();
      expect(FakeSocket.instances).toHaveLength(2);
      transport.close();
    } finally {
      globalThis.setTimeout = originalSetTimeout;
      globalThis.clearTimeout = originalClearTimeout;
    }
  });

  test("une copie intégrée se déclare en aperçu dans configure", () => {
    const transport = new DmxTransport({
      now: () => clock,
      url: "ws://test/ws/dmx",
      source: "preview",
    });
    transport.connect(CONFIG);
    const socket = FakeSocket.instances[FakeSocket.instances.length - 1]!;
    socket.open();

    expect(socket.sent[0]).toBe(
      JSON.stringify({
        type: "configure",
        protocol: "open-dmx",
        device: "/dev/ttyUSB0",
        source: "preview",
        channels: 512,
      }),
    );
    transport.close();
  });

  test("close envoie un blackout puis ferme", () => {
    const { transport, socket } = connectOpen();

    transport.close();

    expect(socket.sent).toEqual([JSON.stringify({ type: "blackout" })]);
    expect(socket.readyState).toBe(3);
    expect(transport.status.connected).toBe(false);
  });

  test("un statut serveur ne remplace ni protocol ni device", () => {
    const { transport, socket } = connectOpen();

    socket.receive(
      JSON.stringify({
        type: "status",
        connected: true,
        protocol: "udmx",
        device: "/dev/autre",
        fps: 40,
        ageSec: 0.02,
        error: "",
      }),
    );

    const status = transport.status;
    expect(status.protocol).toBe("open-dmx");
    expect(status.device).toBe("/dev/ttyUSB0");
    expect(status.fps).toBe(40);
    expect(status.ageSec).toBe(0.02);
    transport.close();
  });

  test("un message serveur illisible est ignoré sans lever", () => {
    const { transport, socket } = connectOpen();
    const before = transport.status;

    for (const data of [
      "{ pas du json",
      new Uint8Array([1, 2, 3]),
      JSON.stringify(null),
      JSON.stringify({ type: "autre" }),
      JSON.stringify({ type: 42 }),
    ]) {
      expect(() => socket.receive(data)).not.toThrow();
    }

    expect(transport.status).toEqual(before);
    transport.close();
  });

  test("une erreur de socket est consignée sans couper la boucle", () => {
    const { transport, socket } = connectOpen();

    socket.onerror?.();

    expect(transport.status.error).toBe("erreur WebSocket");
    expect(transport.status.connected).toBe(true);
    transport.close();
  });

  test("une écriture impossible est consignée, sans lever", () => {
    const { transport, socket } = connectOpen();
    socket.failSend = true;

    clock = 0;
    expect(() => transport.send(frame(1))).not.toThrow();
    expect(transport.status.error).toBe("socket cassé");

    // Le blackout de fermeture échoue aussi : l'erreur est consignée.
    expect(() => transport.close()).not.toThrow();
    expect(transport.status.error).toBe("socket cassé");

    socket.failSend = false;
    transport.close();
    expect(transport.status.connected).toBe(false);
  });

  test("un échec de configure à l'ouverture est consigné", () => {
    const transport = new DmxTransport({ now: () => clock, url: "ws://test/ws/dmx" });
    transport.connect(CONFIG);
    const socket = FakeSocket.instances[FakeSocket.instances.length - 1]!;
    socket.failSend = true;

    expect(() => socket.open()).not.toThrow();
    expect(transport.status.error).toBe("socket cassé");
    expect(transport.status.connected).toBe(true);
    transport.close();
  });

  test("l'adresse par défaut suit le protocole de la page", () => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, "location");

    const url = (protocol: string): string => {
      Object.defineProperty(globalThis, "location", {
        configurable: true,
        value: { protocol, host: "scene.local:8787" },
      });
      const transport = new DmxTransport({ now: () => clock });
      transport.connect(CONFIG);
      const socket = FakeSocket.instances[FakeSocket.instances.length - 1]!;
      transport.close();
      return socket.url;
    };

    try {
      expect(url("https:")).toBe("wss://scene.local:8787/ws/dmx");
      expect(url("http:")).toBe("ws://scene.local:8787/ws/dmx");
    } finally {
      if (previous === undefined) {
        Reflect.deleteProperty(globalThis, "location");
      } else {
        Object.defineProperty(globalThis, "location", previous);
      }
    }
  });
});

/**
 * Propriétés du transport (issue #153).
 *
 * Les 200 cas sont tirés d'un générateur déterministe, avec une horloge
 * simulée : aucun test n'attend de temps réel ni n'ouvre de socket.
 */
function rngFrom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("DmxTransport : propriétés sur 200 cas générés", () => {
  test("T1 · le throttle ne dépasse jamais 40 trames par seconde simulée", () => {
    for (let iteration = 0; iteration < 200; iteration += 1) {
      const { transport, socket } = connectOpen();
      const random = rngFrom(iteration + 1);
      const sentAt: number[] = [];

      clock = 0;
      for (let step = 0; step < 120; step += 1) {
        // Pas de 0 à 12 ms : sans throttle, une seconde contiendrait bien plus
        // de 40 trames, donc la propriété serait rouge.
        clock += Math.floor(random() * 13);
        const before = socket.sent.length;
        transport.send(frame(step % 256));
        if (socket.sent.length > before) sentAt.push(clock);
      }

      for (const start of sentAt) {
        const inWindow = sentAt.filter((at) => at >= start && at < start + 1000).length;
        expect(inWindow).toBeLessThanOrEqual(40);
      }
      transport.close();
    }
  });

  test("T2 · la dernière trame passée à send part au tick suivant", () => {
    for (let iteration = 0; iteration < 200; iteration += 1) {
      const { transport, socket } = connectOpen();
      const random = rngFrom(iteration + 101);

      clock = 0;
      const steps = 1 + Math.floor(random() * 40);
      for (let step = 0; step < steps; step += 1) {
        clock += Math.floor(random() * 40);
        transport.send(frame(step % 256));
      }

      const last = frame(200 + (iteration % 55));
      // 25 ms après le dernier envoi accepté, la trame courante n'est plus
      // retenue par le throttle : elle doit partir telle quelle.
      clock += 25;
      transport.send(last);

      expect(lastSent(socket)).toEqual(last);
      transport.close();
    }
  });

  test("T3 · une taille différente de 512 est ignorée sur 200 tirages", () => {
    for (let iteration = 0; iteration < 200; iteration += 1) {
      const { transport, socket } = connectOpen();
      const random = rngFrom(iteration + 201);
      const size = 1 + Math.floor(random() * 1023);
      if (size === 512) continue;

      clock = 0;
      transport.send(frame(4));
      clock += 100;

      expect(() => transport.send(new Uint8Array(size).fill(9))).not.toThrow();
      expect(socket.sent).toHaveLength(1);
      expect(lastSent(socket)).toEqual(frame(4));
      transport.close();
    }
  });

  test("T4 · une reconnexion renvoie configure avant la trame suivante", () => {
    // Minuterie manuelle : les 200 reconnexions ne doivent pas attendre 500 ms
    // réelles chacune. Le transport reçoit toujours son horloge injectée.
    const pending: Array<() => void> = [];
    const originalSetTimeout = globalThis.setTimeout;
    const originalClearTimeout = globalThis.clearTimeout;
    globalThis.setTimeout = ((handler: () => void) => {
      pending.push(handler);
      return pending.length;
    }) as unknown as typeof setTimeout;
    globalThis.clearTimeout = (() => {}) as unknown as typeof clearTimeout;

    try {
      for (let iteration = 0; iteration < 200; iteration += 1) {
        const random = rngFrom(iteration + 301);
        FakeSocket.instances = [];
        const { transport, socket } = connectOpen();

        clock = 0;
        const before = 1 + Math.floor(random() * 254);
        transport.send(frame(before));
        expect(socket.sent).toHaveLength(1);

        socket.drop();
        expect(pending).toHaveLength(1);
        const reconnect = pending.shift();
        reconnect?.();

        expect(FakeSocket.instances).toHaveLength(2);
        const reconnected = FakeSocket.instances[1]!;
        reconnected.open();

        const configure = JSON.stringify({
          type: "configure",
          protocol: CONFIG.protocol,
          device: CONFIG.device,
          source: "show",
          channels: 512,
        });
        expect(reconnected.sent[0]).toBe(configure);
        expect(reconnected.sent[1]).toEqual(frame(before));

        clock += 25 + Math.floor(random() * 10);
        const after = 1 + Math.floor(random() * 254);
        transport.send(frame(after));

        expect(reconnected.sent[2]).toEqual(frame(after));
        transport.close();
      }
    } finally {
      globalThis.setTimeout = originalSetTimeout;
      globalThis.clearTimeout = originalClearTimeout;
    }
  });
});

describe("étendue déclarée", () => {
  /** Connecte sans vider `sent`, pour lire le `configure` initial. */
  function openFresh() {
    const transport = new DmxTransport({ now: () => clock, url: "ws://test/ws/dmx" });
    transport.connect(CONFIG);
    const socket = FakeSocket.instances[FakeSocket.instances.length - 1]!;
    socket.open();
    return { transport, socket };
  }

  test("un patch de 60 canaux annonce 60 slots sans rouvrir la sortie", () => {
    const { transport, socket } = openFresh();

    transport.setExtent(60);

    // Le premier message est le `configure` de l'ouverture : l'étendue suit.
    expect(socket.sent.slice(1)).toEqual([
      JSON.stringify({ type: "extent", channels: 60 }),
    ]);
    transport.close();
  });

  test("l'étendue déclarée avant connexion part dans configure", () => {
    const transport = new DmxTransport({ now: () => clock, url: "ws://test/ws/dmx" });
    transport.setExtent(34);
    transport.connect(CONFIG);
    const socket = FakeSocket.instances[FakeSocket.instances.length - 1]!;
    socket.open();

    expect(JSON.parse(socket.sent[0] as string)).toMatchObject({
      type: "configure",
      channels: 34,
    });
    transport.close();
  });

  test("une reconnexion réannonce la dernière étendue", async () => {
    const { transport, socket } = openFresh();
    transport.setExtent(34);
    socket.drop();

    await new Promise((resolve) => setTimeout(resolve, 650));

    const reconnected = FakeSocket.instances[1]!;
    reconnected.open();
    expect(JSON.parse(reconnected.sent[0] as string)).toMatchObject({
      type: "configure",
      channels: 34,
    });
    transport.close();
  });

  test("une étendue aberrante est ramenée dans les bornes", () => {
    const { transport, socket } = openFresh();

    transport.setExtent(0);
    transport.setExtent(9999);

    expect(socket.sent.slice(1)).toEqual([
      JSON.stringify({ type: "extent", channels: 1 }),
      JSON.stringify({ type: "extent", channels: 512 }),
    ]);
    transport.close();
  });
});
