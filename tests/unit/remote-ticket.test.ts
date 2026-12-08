import { describe, expect, it } from "bun:test";
import { displayRemoteUrl } from "../../src/shared/remote-ticket";

describe("ticket de la télécommande", () => {
  it("masque le jeton du lien affiché", () => {
    expect(displayRemoteUrl("http://192.168.1.50:8787/remote#t=secret")).toBe(
      "http://192.168.1.50:8787/remote#…",
    );
  });

  it("laisse un lien sans fragment intact", () => {
    expect(displayRemoteUrl("http://192.168.1.50:8787/remote")).toBe(
      "http://192.168.1.50:8787/remote",
    );
  });
});
