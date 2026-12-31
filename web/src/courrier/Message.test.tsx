import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { expect, it, vi } from "vitest";
import { reponseRetenue } from "../../tests/reponse-retenue";
import type { Contenu } from "../sync/lecture";
import { Rendu } from "./Message";

const contenu: Contenu = {
  html: "<p>Reçu de décembre</p>",
  images: [],
  pieces: [{ nom: "recu.pdf", mime: "application/pdf", taille: 9 }],
};

it.each([
  [false, 1],
  [true, 0],
])("en aperçu (%s), une lettre montre %i fois ses pièces", (apercu, pieces) => {
  const vue = render(() => (
    <Rendu id="1-1-1" contenu={contenu} apercu={apercu} />
  ));
  expect(vue.queryAllByText("recu.pdf").length > 0 ? 1 : 0).toBe(pieces);
});

it("laisse réessayer après l’échec du relais et enlève l’avis une fois l’image chargée", async () => {
  const premiere = reponseRetenue();
  const requete = vi
    .fn()
    .mockReturnValueOnce(premiere.promise)
    .mockResolvedValueOnce(
      new Response(new Uint8Array([9]), {
        headers: { "content-type": "image/png" },
      }),
    );
  const lettre: Contenu = {
    html: '<img src="cid:pli-0">',
    images: [{ type: "distante", url: "https://images.test/logo.png" }],
    pieces: [],
  };
  const vue = render(() => <Rendu id="1" contenu={lettre} requete={requete} />);
  const bouton = () => vue.getByRole("button", { name: /Afficher les images/ });
  const avis = /Pli n’a pas pu afficher/;
  expect(vue.queryByText(avis)).toBeNull();
  fireEvent.click(bouton());
  expect(
    (
      (await vue.findByRole("button", {
        name: /Chargement des images/,
      })) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  premiere.resolve(new Response(null, { status: 404 }));
  await vue.findByText(avis);
  expect((bouton() as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(bouton());
  await waitFor(() =>
    expect(
      (vue.getByTitle("Contenu du message") as HTMLIFrameElement).srcdoc,
    ).toContain("data:image/png;base64,CQ=="),
  );
  expect(vue.queryByText(avis)).toBeNull();
  expect(vue.queryByRole("button", { name: /Afficher les images/ })).toBeNull();
  expect(requete).toHaveBeenCalledTimes(2);
});

it.each([true, false])(
  "n’offre aucun chargement pour le seul pixel, aperçu %s",
  (apercu) => {
    const lettre: Contenu = {
      html: '<img src="cid:pli-0">',
      images: [{ type: "distante", url: "https://img.test/open.gif" }],
      pieces: [],
    };
    const vue = render(() => <Rendu id="1" contenu={lettre} apercu={apercu} />);
    expect(
      vue.queryByRole("button", { name: /Afficher les images/ }),
    ).toBeNull();
  },
);
