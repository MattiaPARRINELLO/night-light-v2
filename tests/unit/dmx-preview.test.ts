/**
 * Tests du client de prévisualisation DMX (issue #175).
 *
 * Le WebSocket et les minuteries sont remplacés par des doublures : on vérifie
 * la lecture seule, la fraîcheur d'une trame, la bascule vers l'univers local
 * et le recul de reconnexion sans serveur ni attente réelle.
 */

import { beforeEach, describe, expect, test } from "bun:test";

import { DmxPreviewClient, type PreviewSocket, type PreviewState } from "../../src/dmx/preview";

class FakeSocket implements PreviewSocket {
  static instances: FakeSocket[] = [];

  binaryType = "blob";
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }

  close(): void {
    this.closed = true;
  }

  open(): void {
    this.onopen?.();
  }

  receive(data: unknown): void {
    this.onmessage?.({ data });
  }

  drop(): void {
    this.onclose?.();
  }
}

interface FakeTimer {
  id: number;
  callback: () => void;
  delayMs: number;
}

let clock = 0;
let timers: FakeTimer[] = [];
let nextTimerId = 1;

function frame(value: number): ArrayBuffer {
  return new Uint8Array(512).fill(value).buffer;
}

function makeClient(onState?: (state: PreviewState) => void): DmxPreviewClient {
  return new DmxPreviewClient({
    url: "ws://test/ws/dmx-preview",
    now: () => clock,
    createSocket: (url) => new FakeSocket(url),
    schedule: (callback, delayMs) => {
      const timer = { id: nextTimerId, callback, delayMs };
      nextTimerId += 1;
      timers.push(timer);
      return timer.id as unknown as ReturnType<typeof setTimeout>;
    },
    cancel: (handle) => {
      const id = handle as unknown as number;
      timers = timers.filter((timer) => timer.id !== id);
    },
    onState,
  });
}

function lastSocket(): FakeSocket {
  const socket = FakeSocket.instances[FakeSocket.instances.length - 1];
  if (socket === undefined) throw new Error("aucun socket ouvert");
  return socket;
}

function runNextTimer(): FakeTimer {
  const timer = timers.shift();
  if (timer === undefined) throw new Error("aucune minuterie en attente");
  timer.callback();
  return timer;
}

beforeEach(() => {
  clock = 0;
  timers = [];
  nextTimerId = 1;
  FakeSocket.instances = [];
});

describe("DmxPreviewClient", () => {
  test("start ouvre le canal de prévisualisation en attente", () => {
    const client = makeClient();
    client.start();

    expect(FakeSocket.instances).toHaveLength(1);
    expect(lastSocket().url).toBe("ws://test/ws/dmx-preview");
    expect(lastSocket().binaryType).toBe("arraybuffer");
    expect(client.currentState).toBe("waiting");
  });

  test("une trame de 512 octets donne l'état synchronisé", () => {
    const states: PreviewState[] = [];
    const client = makeClient((state) => states.push(state));
    client.start();
    lastSocket().open();

    clock = 120;
    lastSocket().receive(frame(7));
    const read = client.read();

    expect(read).not.toBeNull();
    expect(Array.from(read ?? [])).toEqual(Array.from(new Uint8Array(512).fill(7)));
    expect(client.currentState).toBe("synced");
    expect(states).toContain("synced");
  });

  test("deux trames donnent un mélange interpolable", () => {
    const client = makeClient();
    client.start();
    lastSocket().open();

    clock = 100;
    lastSocket().receive(frame(1));
    clock = 125;
    lastSocket().receive(frame(2));

    const sample = client.sample(137);

    expect(sample?.frame[0]).toBe(2);
    expect(sample?.blend?.previous[0]).toBe(1);
    // Une trame de retard : 137 − 25 = 112, soit 12 ms sur les 25 ms.
    expect(sample?.blend?.mix).toBeCloseTo(0.48, 2);
  });

  test("une seule trame n'a rien à interpoler", () => {
    const client = makeClient();
    client.start();
    lastSocket().open();

    clock = 100;
    lastSocket().receive(frame(3));

    expect(client.sample(125)?.blend).toBeNull();
  });

  test("une trame d'une autre taille est ignorée", () => {    const client = makeClient();
    client.start();
    lastSocket().open();

    clock = 10;
    lastSocket().receive(new Uint8Array(511).fill(9).buffer);
    lastSocket().receive(new Uint8Array(512).fill(9));

    expect(client.read()).toBeNull();
    expect(client.currentState).toBe("waiting");
  });

  test("sans trame depuis une seconde, la main revient à l'univers local", () => {
    const client = makeClient();
    client.start();
    lastSocket().open();

    clock = 100;
    lastSocket().receive(frame(4));
    expect(client.read(1000)).not.toBeNull();

    clock = 1101;
    expect(client.read()).toBeNull();
    expect(client.currentState).toBe("absent");
  });

  test("sans aucune trame, l'état passe de en attente à show absent", () => {
    const client = makeClient();
    client.start();
    lastSocket().open();

    clock = 900;
    expect(client.read()).toBeNull();
    expect(client.currentState).toBe("waiting");

    clock = 1001;
    expect(client.read()).toBeNull();
    expect(client.currentState).toBe("absent");
  });

  test("stop ferme le socket proprement et annule la reconnexion", () => {
    const client = makeClient();
    client.start();
    const socket = lastSocket();
    client.stop();

    expect(socket.closed).toBe(true);
    expect(timers).toHaveLength(0);
    expect(client.currentState).toBe("absent");
    expect(client.read()).toBeNull();
    expect(FakeSocket.instances).toHaveLength(1);

    // Après une coupure, le stop annule la tentative déjà planifiée.
    client.start();
    lastSocket().drop();
    expect(timers).toHaveLength(1);
    client.stop();
    expect(timers).toHaveLength(0);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  test("la reconnexion recule de 500 ms à 4 s puis plafonne", () => {
    const client = makeClient();
    client.start();

    const delays: number[] = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      lastSocket().drop();
      const timer = runNextTimer();
      delays.push(timer.delayMs);
    }

    expect(delays).toEqual([500, 1000, 2000, 4000]);

    lastSocket().drop();
    expect(runNextTimer().delayMs).toBe(4000);
    client.stop();
  });

  test("une connexion réussie remet le délai de reconnexion au minimum", () => {
    const client = makeClient();
    client.start();
    lastSocket().drop();
    runNextTimer();

    // Le nouveau socket s'ouvre : le prochain échec repart de 500 ms.
    lastSocket().open();
    lastSocket().drop();

    expect(runNextTimer().delayMs).toBe(500);
    client.stop();
  });

  test("un ancien socket ne peut ni écraser la trame ni l'état du nouveau", () => {
    const client = makeClient();
    client.start();
    const first = lastSocket();
    first.drop();
    runNextTimer();
    lastSocket().open();

    clock = 50;
    first.receive(frame(6));
    expect(client.read()).toBeNull();
  });
});
