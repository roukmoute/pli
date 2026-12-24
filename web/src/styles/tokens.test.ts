// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const css = readFileSync(join(import.meta.dirname, "tokens.css"), "utf8");

/** Couleurs déclarées dans le premier bloc qui suit ce sélecteur. */
function palette(selecteur: string) {
  const debut = css.indexOf(`${selecteur} {`);
  if (debut < 0) throw new Error(`Bloc absent : ${selecteur}`);
  const bloc = css.slice(debut, css.indexOf("}", debut));
  return new Map(
    [...bloc.matchAll(/--([\w-]+):\s*#([\da-f]{3,6});/gi)].map(
      ([, cle, hex]) => [cle, hex],
    ),
  );
}
const PALETTES = {
  clair: palette(":root"),
  sombre: palette('[data-theme="sombre"]'),
  systeme: palette('[data-theme="systeme"]'),
};
let couleurs = PALETTES.clair;

function luminance(cle: string) {
  const valeur = couleurs.get(cle);
  if (!valeur) throw new Error(`Couleur absente du thème : ${cle}`);
  const hex =
    valeur.length === 3 ? [...valeur].map((c) => c + c).join("") : valeur;
  const [r, g, b] = [0, 2, 4].map((offset) => {
    const canal = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return canal <= 0.04045 ? canal / 12.92 : ((canal + 0.055) / 1.055) ** 2.4;
  });
  return r * 0.2126 + g * 0.7152 + b * 0.0722;
}

it.each(["clair", "sombre"] as const)(
  "respecte les seuils AA du thème %s sur le fond, la surface de lecture et les commandes",
  (theme) => {
    couleurs = PALETTES[theme];
    const controles: [string, string, number][] = [
      ["sur-commande", "commande", 4.5],
      ["sur-commande", "commande-survol", 4.5],
      ["sur-commande", "violet-pli", 4.5],
      ["tri", "fond-tri", 4.5],
    ];
    for (const fond of ["surface", "fond"]) {
      for (const texte of [
        "texte",
        "texte-secondaire",
        "commande",
        "tri",
        "erreur",
      ])
        controles.push([texte, fond, 4.5]);
      for (const trait of ["focus", "bord-controle", "bleu-pli", "violet-pli"])
        controles.push([trait, fond, 3]);
    }
    for (const [premier, second, minimum] of controles) {
      const a = luminance(premier);
      const b = luminance(second);
      expect(
        (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
        `${premier} sur ${second}`,
      ).toBeGreaterThanOrEqual(minimum);
    }
  },
);

it("donne au thème système, la nuit venue, les couleurs du thème sombre", () => {
  expect(PALETTES.systeme).toEqual(PALETTES.sombre);
  expect(PALETTES.sombre.size).toBe(15);
});
