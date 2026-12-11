import { expect, it, vi } from "vitest";
import { type FenetreVisible, suivreEcranVisible } from "./ecran";

// Fenêtre factice : la vue visible, ses écouteurs et les propriétés posées sur la page.
function fenetre(
  vue: { height: number; offsetTop: number; scale: number } | null,
  innerHeight = 844,
) {
  const proprietes = new Map<string, string>();
  const ecouteurs = new Map<string, () => void>();
  const visualViewport = vue && {
    ...vue,
    addEventListener: vi.fn((type: string, ecouter: () => void) =>
      ecouteurs.set(type, ecouter),
    ),
    removeEventListener: vi.fn((type: string) => ecouteurs.delete(type)),
  };
  const style = {
    setProperty: (nom: string, valeur: string) => proprietes.set(nom, valeur),
    removeProperty: (nom: string) => {
      proprietes.delete(nom);
      return "";
    },
  };
  const ecran = {
    innerHeight,
    visualViewport,
    document: { documentElement: { style } },
  } as unknown as FenetreVisible;
  return { ecran, vue: visualViewport, proprietes, ecouteurs };
}

it("borne la page à l’écran visible et mesure ce que cache le clavier", () => {
  const { ecran, vue, proprietes, ecouteurs } = fenetre({
    height: 844,
    offsetTop: 0,
    scale: 1,
  });
  const arreter = suivreEcranVisible(ecran);
  expect(Object.fromEntries(proprietes)).toEqual({
    "--hauteur-visible": "844px",
    "--clavier": "0px",
  });
  // Le clavier s’ouvre : la vue visible perd 340 px en bas.
  Object.assign(vue as object, { height: 504 });
  ecouteurs.get("resize")?.();
  expect(Object.fromEntries(proprietes)).toEqual({
    "--hauteur-visible": "504px",
    "--clavier": "340px",
  });
  // La page glisse sous le clavier : le haut de la vue descend de 40 px.
  Object.assign(vue as object, { offsetTop: 40 });
  ecouteurs.get("scroll")?.();
  expect(proprietes.get("--clavier")).toBe("300px");
  // Un zoom au pincement ne réduit pas la page ; la fin du zoom la borne de nouveau.
  Object.assign(vue as object, { scale: 2, height: 422, offsetTop: 0 });
  ecouteurs.get("resize")?.();
  expect(proprietes.size).toBe(0);
  Object.assign(vue as object, { scale: 1, height: 844 });
  ecouteurs.get("resize")?.();
  expect(proprietes.get("--hauteur-visible")).toBe("844px");
  arreter();
  expect([...ecouteurs.keys()]).toEqual([]);
  expect(proprietes.size).toBe(0);
});

it("ne compte jamais de clavier négatif et se passe d’une vue visible absente", () => {
  // Avec interactive-widget=resizes-content, la fenêtre se réduit avec la vue.
  const { ecran, proprietes } = fenetre(
    { height: 504, offsetTop: 4, scale: 1 },
    500,
  );
  suivreEcranVisible(ecran);
  expect(proprietes.get("--clavier")).toBe("0px");
  const sans = fenetre(null);
  const arreter = suivreEcranVisible(sans.ecran);
  expect(sans.proprietes.size).toBe(0);
  arreter();
});
