import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { relireSansClic } from "./relecture";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function enLigne(valeur: boolean) {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(valeur);
}
const retour = () => window.dispatchEvent(new Event("online"));

// Lettre dont le contenu arrive à la lecture numéro `livree`.
function lettre(livree = Number.POSITIVE_INFINITY) {
  let lectures = 0;
  const lire = vi.fn(async () => {
    lectures += 1;
  });
  return { lire, manque: () => lectures < livree };
}

it("relit en ligne un contenu qui manque à 0,5 s, 1 s puis 2 s, et s’arrête quand il arrive", async () => {
  enLigne(true);
  const { lire, manque } = lettre(4);
  const arreter = relireSansClic(lire, manque, () => false);
  expect(lire).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(499);
  expect(lire).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(lire).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(999);
  expect(lire).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(lire).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(2000);
  expect(lire).toHaveBeenCalledTimes(4);
  // Le contenu est arrivé : plus rien n’est programmé.
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(60000);
  expect(lire).toHaveBeenCalledTimes(4);
  arreter();
});

it("hors ligne, attend le retour du réseau, relit aussitôt puis reprend à 0,5 s", async () => {
  enLigne(true);
  const { lire, manque } = lettre();
  const arreter = relireSansClic(lire, manque, () => false);
  await vi.advanceTimersByTimeAsync(1500);
  expect(lire).toHaveBeenCalledTimes(3);
  enLigne(false);
  // L’essai déjà programmé part, puis plus rien tant que le réseau manque.
  await vi.advanceTimersByTimeAsync(2000);
  expect(lire).toHaveBeenCalledTimes(4);
  await vi.advanceTimersByTimeAsync(60000);
  expect(lire).toHaveBeenCalledTimes(4);
  enLigne(true);
  retour();
  expect(lire).toHaveBeenCalledTimes(5);
  await vi.advanceTimersByTimeAsync(500);
  expect(lire).toHaveBeenCalledTimes(6);
  arreter();
});

it("rafraîchit une copie gardée à l’ouverture et au retour du réseau, sans autre essai", async () => {
  enLigne(true);
  const lire = vi.fn(async () => {});
  const arreter = relireSansClic(
    lire,
    () => false,
    () => true,
  );
  expect(lire).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(60000);
  retour();
  expect(lire).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(60000);
  expect(lire).toHaveBeenCalledTimes(2);
  arreter();
});

it("ne relit pas un contenu déjà là, ni à l’ouverture ni au retour du réseau", async () => {
  enLigne(true);
  const lire = vi.fn(async () => {});
  const arreter = relireSansClic(
    lire,
    () => false,
    () => false,
  );
  retour();
  await vi.advanceTimersByTimeAsync(60000);
  expect(lire).not.toHaveBeenCalled();
  arreter();
});

it("un essai programmé ne relit pas un contenu arrivé entre-temps", async () => {
  enLigne(true);
  let manque = true;
  const lire = vi.fn(async () => {});
  const arreter = relireSansClic(
    lire,
    () => manque,
    () => false,
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(1);
  // « Réessayer » a livré le contenu avant l’essai programmé.
  manque = false;
  await vi.advanceTimersByTimeAsync(60000);
  expect(lire).toHaveBeenCalledOnce();
  arreter();
});

it("une lettre fermée ne relit plus rien, pas même après une lecture qui aboutit ensuite", async () => {
  enLigne(true);
  const programmee = lettre();
  const fermer = relireSansClic(
    programmee.lire,
    programmee.manque,
    () => false,
  );
  await vi.advanceTimersByTimeAsync(0);
  fermer();
  await vi.advanceTimersByTimeAsync(60000);
  retour();
  expect(programmee.lire).toHaveBeenCalledOnce();

  let livrer = () => {};
  const lire = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        livrer = resolve;
      }),
  );
  relireSansClic(
    lire,
    () => true,
    () => false,
  )();
  livrer();
  await vi.advanceTimersByTimeAsync(60000);
  expect(lire).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
