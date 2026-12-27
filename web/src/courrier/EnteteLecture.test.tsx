import { render } from "@solidjs/testing-library";
import { expect, it } from "vitest";
import type { Entete } from "../sync/lecture";
import { Auteur, TitreFil } from "./EnteteLecture";

const lettre: Entete = {
  id: "1-2-3",
  objet: "Les épreuves",
  nom: "Camille",
  adresse: "camille@recette.test",
  destinataires: {
    to: [{ name: "Alice", address: "alice@recette.test" }],
    cc: [
      { name: null, address: "noa@recette.test" },
      { name: "Zoé", address: "zoe@recette.test" },
    ],
    bcc: [{ name: "Jules", address: "jules@recette.test" }],
  },
  date: 1,
  non_lu: false,
};

it("regroupe les participants par adresse et limite les pastilles sans perdre les noms", () => {
  const titre = (messages: Entete[]) =>
    render(() => <TitreFil objet={lettre.objet} messages={messages} />);
  const quatre = titre([lettre, lettre]);
  expect(quatre.container.querySelectorAll('[role="img"]')).toHaveLength(4);
  expect(quatre.container.textContent).not.toContain("+0");
  expect(quatre.container.textContent).not.toContain("Jules");
  const cinq = titre([
    lettre,
    { ...lettre, nom: "Lou", adresse: "lou@recette.test" },
    { ...lettre, nom: "Noa", adresse: "noa@recette.test" },
  ]);
  expect(cinq.container.querySelectorAll('[role="img"]')).toHaveLength(4);
  expect(cinq.container.textContent).toContain("+1");
  expect(cinq.container.textContent).toContain("Camille, Alice, Noa, Zoé, Lou");
});

it("indique auteur, destinataires et copies sans exposer de copie cachée", () => {
  const vue = render(() => <Auteur message={lettre} />);
  expect(vue.container.textContent).toContain("Camille <camille@recette.test>");
  const liens = vue.container.querySelectorAll(
    'a[href*="camille%40recette.test"]',
  );
  expect(liens).toHaveLength(2);
  expect(liens[0].getAttribute("tabindex")).toBe("-1");
  expect(liens[1].getAttribute("tabindex")).toBeNull();
  expect(
    vue.getByRole("link", { name: "Alice <alice@recette.test>" }),
  ).toBeTruthy();
  expect(
    vue.getByRole("link", { name: "Zoé <zoe@recette.test>" }),
  ).toBeTruthy();
  expect(vue.container.textContent).not.toContain("Jules");
});

it("ne répète pas l’adresse sans nom et garde un auteur sans adresse lisible", () => {
  const sansNom = render(() => <Auteur message={{ ...lettre, nom: null }} />);
  expect(sansNom.container.textContent).not.toContain("<camille@recette.test>");
  const anonyme = { ...lettre, nom: null, adresse: null, destinataires: {} };
  const vue = render(() => (
    <>
      <TitreFil objet="" messages={[anonyme]} />
      <Auteur message={anonyme} />
    </>
  ));
  expect(vue.container.querySelectorAll('[role="img"]')).toHaveLength(1);
  expect(vue.container.textContent).toContain("Expéditeur inconnu");
  expect(vue.container.textContent).not.toContain("null");
});

it("ne transforme pas une adresse incomplète en lien", () => {
  const vue = render(() => (
    <Auteur message={{ ...lettre, adresse: "incomplète", destinataires: {} }} />
  ));
  expect(vue.container.querySelector("a")).toBeNull();
});
