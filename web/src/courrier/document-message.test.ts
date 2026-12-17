import { expect, it } from "vitest";
import type { Contenu } from "../sync/lecture";
import { documentMessage } from "./document-message";

const lettre = (html: string): Contenu => ({ html, images: [], pieces: [] });
const lire = (source: string) =>
  new DOMParser().parseFromString(source, "text/html");

it("garde la feuille de style et les attributs de mise en forme de la lettre", () => {
  const html =
    '<style>.titre{color:#c0392b}</style><table width="600" bgcolor="#fff"><tr><td class="titre" style="font-size:20px">Soldes</td></tr></table>';
  const doc = lire(documentMessage(lettre(html), false, new Map()));
  expect(doc.body.innerHTML).toBe(
    html.replace("<tr>", "<tbody><tr>").replace("</table>", "</tbody></table>"),
  );
  // Sans autorisation, la lettre ne charge aucune image distante, même par sa feuille.
  expect(
    doc
      .querySelector('meta[http-equiv="Content-Security-Policy"]')
      ?.getAttribute("content"),
  ).toContain("default-src 'none'; img-src data:;");
  // Aucune image ne dépasse le cadre, quel que soit le style de la lettre.
  expect(doc.head.querySelector("style")?.textContent).toContain(
    "img{max-width:100%!important;height:auto}",
  );
});

it("garde à une image réduite les proportions de ses attributs, même d’un pixel", () => {
  const doc = lire(
    documentMessage(
      lettre(
        [
          '<img alt="logo" width="150" height="50">',
          '<img alt="entretoise" width="1" height="20" style="display:block">',
          '<img alt="filet" width="600" height="1">',
          '<img alt="large" width="150">',
          '<img alt="haute" height="50">',
          '<img alt="fluide" width="100%" height="50">',
        ].join(""),
      ),
      false,
      new Map(),
    ),
  );
  const style = (alt: string) =>
    doc.querySelector(`img[alt="${alt}"]`)?.getAttribute("style");
  expect(style("logo")).toBe("aspect-ratio:150/50;");
  expect(style("entretoise")).toBe("aspect-ratio:1/20;display:block");
  expect(style("filet")).toBe("aspect-ratio:600/1;");
  for (const alt of ["large", "haute", "fluide"]) expect(style(alt)).toBeNull();
});

it("n’appelle aucun fond distant avant l’autorisation du lecteur", () => {
  const html =
    '<style>@import url("https://style.tiers.test/import.css");body{background:url("https://fond.tiers.test/corps.png") no-repeat}.logo{background:url( data:image/png;base64,AAAA )}</style>' +
    "<div style=\"background-image:url('https://fond.tiers.test/bloc.png');color:red\">bloc</div>" +
    '<p style="">vide</p>';
  const bloque = lire(documentMessage(lettre(html), false, new Map()));
  expect(bloque.body.querySelector("style")?.textContent).toBe(
    "body{background:none no-repeat}.logo{background:url( data:image/png;base64,AAAA )}",
  );
  expect(bloque.querySelector("div")?.getAttribute("style")).toBe(
    "background-image:none;color:red",
  );
  expect(bloque.querySelector("p")?.getAttribute("style")).toBe("");
  // Autorisées, les images distantes reviennent, fonds compris ; l’import reste écarté.
  const permis = lire(documentMessage(lettre(html), true, new Map()));
  expect(permis.body.querySelector("style")?.textContent).toBe(
    'body{background:url("https://fond.tiers.test/corps.png") no-repeat}.logo{background:url( data:image/png;base64,AAAA )}',
  );
  expect(permis.querySelector("div")?.getAttribute("style")).toBe(
    "background-image:url('https://fond.tiers.test/bloc.png');color:red",
  );
});
