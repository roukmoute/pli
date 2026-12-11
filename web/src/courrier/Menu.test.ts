import { expect, it } from "vitest";
import { horsDe } from "./Menu";

it("situe un point hors du cadre d’une fenêtre modale, bords compris dedans", () => {
  const cadre = { left: 10, right: 110, top: 20, bottom: 220 };
  const element = { getBoundingClientRect: () => cadre } as Element;
  for (const [clientX, clientY, hors] of [
    [10, 20, false],
    [110, 220, false],
    [9, 100, true],
    [111, 100, true],
    [50, 19, true],
    [50, 221, true],
  ] as const)
    expect(horsDe(element, { clientX, clientY })).toBe(hors);
});
