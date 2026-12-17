import { expect, it, vi } from "vitest";
import { lectureUnique, type PageVisible, relireAuRetour } from "./au-retour";

function page() {
  const ecouteurs = new Set<() => void>();
  const p = {
    visibilityState: "visible" as DocumentVisibilityState,
    addEventListener: (_: "visibilitychange", e: () => void) => {
      ecouteurs.add(e);
    },
    removeEventListener: (_: "visibilitychange", e: () => void) => {
      ecouteurs.delete(e);
    },
    basculer(etat: DocumentVisibilityState) {
      p.visibilityState = etat;
      for (const e of ecouteurs) e();
    },
    ecouteurs,
  };
  return p satisfies PageVisible;
}

it("relit au retour sur l’onglet, au plus une fois par délai", () => {
  const p = page();
  let maintenant = 1_000;
  const relire = vi.fn();
  const arreter = relireAuRetour(relire, 500, p, () => maintenant);
  maintenant = 1_499;
  p.basculer("visible");
  expect(relire).not.toHaveBeenCalled();
  // Le délai atteint, le retour relit ; un onglet caché ne relit pas.
  maintenant = 1_500;
  p.basculer("hidden");
  expect(relire).not.toHaveBeenCalled();
  p.basculer("visible");
  expect(relire).toHaveBeenCalledTimes(1);
  maintenant = 1_999;
  p.basculer("visible");
  expect(relire).toHaveBeenCalledTimes(1);
  maintenant = 2_000;
  p.basculer("visible");
  expect(relire).toHaveBeenCalledTimes(2);
  arreter();
  expect(p.ecouteurs.size).toBe(0);
});

it("suit la page et l’horloge du navigateur par défaut", () => {
  vi.useFakeTimers({ now: 10_000 });
  try {
    const relire = vi.fn();
    const arreter = relireAuRetour(relire);
    vi.setSystemTime(70_000);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(relire).toHaveBeenCalledTimes(
      document.visibilityState === "visible" ? 1 : 0,
    );
    arreter();
  } finally {
    vi.useRealTimers();
  }
});

it("lit au premier affichage, puis seulement quand on relit une donnée déjà lue", () => {
  const lire = vi.fn(async () => {});
  const lecture = lectureUnique(lire);
  lecture.relire();
  expect(lire).not.toHaveBeenCalled();
  lecture.assurer();
  lecture.assurer();
  expect(lire).toHaveBeenCalledTimes(1);
  lecture.relire();
  expect(lire).toHaveBeenCalledTimes(2);
});
