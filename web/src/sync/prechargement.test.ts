import { flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { auRepos, lectureAuClavier, reseauContraint } from "./prechargement";

afterEach(() => vi.useRealTimers());

it("tient le réseau pour contraint en économie de données ou en débit 2G", () => {
  // jsdom, comme Firefox et Safari, ne décrit pas sa connexion.
  expect(reseauContraint()).toBe(false);
  expect(reseauContraint({})).toBe(false);
  expect(reseauContraint({ saveData: false, effectiveType: "4g" })).toBe(false);
  expect(reseauContraint({ effectiveType: "3g" })).toBe(false);
  expect(reseauContraint({ saveData: true, effectiveType: "4g" })).toBe(true);
  expect(reseauContraint({ effectiveType: "2g" })).toBe(true);
  expect(reseauContraint({ effectiveType: "slow-2g" })).toBe(true);
});

it("attend le repos du navigateur, ou une courte pause sans requestIdleCallback, et y renonce sur demande", () => {
  vi.useFakeTimers();
  const action = vi.fn();
  auRepos(action);
  vi.advanceTimersByTime(199);
  expect(action).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(action).toHaveBeenCalledTimes(1);
  auRepos(action)();
  vi.advanceTimersByTime(1000);
  expect(action).toHaveBeenCalledTimes(1);
  const demander = vi.fn(() => 7);
  const renoncer = vi.fn();
  vi.stubGlobal("requestIdleCallback", demander);
  vi.stubGlobal("cancelIdleCallback", renoncer);
  const annuler = auRepos(action);
  expect(demander).toHaveBeenCalledWith(action, { timeout: 2000 });
  vi.advanceTimersByTime(1000);
  expect(action).toHaveBeenCalledTimes(1);
  annuler();
  expect(renoncer).toHaveBeenCalledWith(7);
});

it("retient si l’on parcourt la page au clavier ou au pointeur", () => {
  expect(lectureAuClavier()).toBe(false);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
  flush();
  expect(lectureAuClavier()).toBe(false);
  for (const touche of ["Tab", "ArrowDown", "Enter"]) {
    document.dispatchEvent(new Event("pointerdown"));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: touche }));
    flush();
    expect(lectureAuClavier()).toBe(true);
  }
  document.dispatchEvent(new Event("pointerdown"));
  flush();
  expect(lectureAuClavier()).toBe(false);
});
