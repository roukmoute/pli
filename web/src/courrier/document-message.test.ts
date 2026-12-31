import { expect, it } from "vitest";
import type { Contenu } from "../sync/lecture";
import { documentMessage } from "./document-message";

const lettre = (html: string): Contenu => ({ html, images: [], pieces: [] });
const lire = ({ srcdoc }: ReturnType<typeof documentMessage>) =>
  new DOMParser().parseFromString(srcdoc, "text/html");

it("retire les pixels bloqués, même en présence d’une ancienne copie de l’image", () => {
  const contenu = lettre(
    '<img alt="Suivi" src="cid:pli-0"><img alt="Logo" src="cid:pli-1">',
  );
  contenu.images = [
    { type: "distante", url: "https://spgo.io/q/fictif" },
    { type: "distante", url: "https://images.test/logo" },
  ];
  const images = new Map([
    [0, "data:image/png;base64,AQ=="],
    [1, "data:image/png;base64,Ag=="],
  ]);
  for (const accord of [false, images] as const) {
    const doc = lire(documentMessage(contenu, accord, new Map()));
    expect(doc.images).toHaveLength(1);
    expect(doc.images[0].alt).toBe("Logo");
    expect(doc.images[0].getAttribute("src")).toBe(
      accord ? images.get(1) : null,
    );
  }
});

it("ouvre chaque site dans son propre onglet, même pour une lettre en cache", () => {
  const contenu = lettre(
    '<a href="https://site.test/article?a=1&amp;b=2#texte" target="_self" rel="opener"><strong>Voir</strong></a>' +
      '<a href="HTTP://site.test/" target="_top">Autre</a>' +
      '<a href="mailto:alice@recette.test">Écrire</a>',
  );
  const avant = contenu.html;
  for (const distantes of [false, new Map()] as const) {
    const cadre = documentMessage(contenu, distantes, new Map());
    expect(cadre.sandbox).toBe("allow-popups allow-popups-to-escape-sandbox");
    const [bouton, autre, courrier] = lire(cadre).links;
    for (const lien of [bouton, autre]) {
      expect(lien.target).toBe("_blank");
      expect(lien.rel).toBe("noopener noreferrer");
    }
    expect(bouton.href).toBe("https://site.test/article?a=1&b=2#texte");
    expect(courrier.href).toBe("mailto:alice@recette.test");
    expect(courrier.hasAttribute("target")).toBe(false);
    expect(contenu.html).toBe(avant);
  }
});

it("garde le cadre sans permission en l’absence de lien web", () => {
  const contenu = lettre(
    '<a>Sans lien</a><a href="mailto:alice@recette.test">Écrire</a>',
  );
  expect(documentMessage(contenu, false, new Map()).sandbox).toBe("");
});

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
  // Un fond distant peut lui-même signaler une ouverture.
  const permis = lire(documentMessage(lettre(html), new Map(), new Map()));
  expect(permis.body.innerHTML).toBe(bloque.body.innerHTML);
  expect(permis.head.innerHTML).toBe(bloque.head.innerHTML);
});
