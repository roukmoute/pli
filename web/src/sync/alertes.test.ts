import { afterEach, expect, it, vi } from "vitest";
import { alerter } from "./alertes";
import type { Fil } from "./vues";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const fil = {
  id: "projet",
  date: Math.floor(Date.now() / 1000) + 5,
  non_lu: true,
  alerte: true,
  expediteur: { nom: "Léa", adresse: "lea@recette.test" },
  message: "1-1-8",
} as Fil;

it("alerte une seule fois à l’arrivée même en Réception unifiée, sans dévoiler l’objet", () => {
  const notification = Object.assign(
    vi.fn(function Bureau(this: { onclick: unknown }) {
      this.onclick = null;
    }),
    { permission: "denied" },
  );
  vi.stubGlobal("Notification", notification);
  alerter(1, fil);
  notification.permission = "granted";
  alerter(1, { ...fil, alerte: false });
  alerter(1, { ...fil, non_lu: false });
  alerter(1, { ...fil, date: 1 });
  expect(notification).not.toHaveBeenCalled();
  alerter(1, fil);
  alerter(1, fil);
  expect(notification).toHaveBeenCalledTimes(1);
  expect(notification).toHaveBeenCalledWith("Nouveau mail de Léa", {
    tag: JSON.stringify([1, fil.message, fil.date]),
  });
  alerter(2, fil);
  alerter(1, { ...fil, message: "1-1-9" });
  expect(notification).toHaveBeenCalledTimes(3);
  const focus = vi.spyOn(window, "focus").mockImplementation(() => {});
  (notification.mock.instances[0] as unknown as { onclick(): void }).onclick();
  expect(focus).toHaveBeenCalledOnce();
});
it("une plateforme sans notifications ne bloque jamais l’arrivée", () => {
  vi.stubGlobal("Notification", undefined);
  alerter(4, fil);
  vi.stubGlobal(
    "Notification",
    Object.assign(
      () => {
        throw Error();
      },
      { permission: "granted" },
    ),
  );
  expect(() => alerter(4, fil)).not.toThrow();
});
