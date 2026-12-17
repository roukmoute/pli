import { expect, it } from "vitest";
import { creerVisiteFlux } from "./Flux";

it("attend la visite pour présenter le Flux, au lieu de clignoter", () => {
  const visite = creerVisiteFlux({
    visiter: () => new Promise(() => {}),
    presenter: async () => {},
  });
  visite.assurer();
  expect(visite.presentee()).toBe(true);
});
