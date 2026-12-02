/**
 * Tests du transport DMX (issue #149).
 *
 * Le transport est un simple adaptateur : on remplace le WebSocket global par
 * une doublure et l'horloge par une variable, pour vérifier le throttle, la
 * reconnexion et le blackout sans serveur ni matériel.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { DmxTransport } from "../../src/core/dmx/transport";
import type { TransportConfig } from "../../src/core/dmx/types";

const CONFIG: TransportConfig = { protocol: "open-dmx", device: "/dev/ttyUSB0" };

class FakeSocket {
  static instances: FakeSocket[] = [];

  readyState = 0;
  binaryType = "blob";
  sent: Array<string | Uint8Array> = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }

  send(data: string | Uint8Array): void {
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

  drop(): void {
    this.readyState = 3;
    this.onclose?.();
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

  test("une trame de 511 octets est ignorée sans lever", () => {
    const { transport, socket } = connectOpen();

    expect(() => transport.send(new Uint8Array(511).fill(9))).not.toThrow();
    expect(socket.sent).toHaveLength(0);
    expect(transport.status.error).toBe("");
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
      JSON.stringify({ type: "configure", protocol: "open-dmx", device: "/dev/ttyUSB0" }),
    );
    // La dernière trame est rejouée : la salle retrouve son état sans attendre.
    expect(reconnected.sent[1]).toEqual(frame(3));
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
});
