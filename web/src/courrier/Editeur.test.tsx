import { fireEvent, render } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Editeur from "./Editeur";

// jsdom n’exécute pas les commandes d’édition et ne calcule pas le texte affiché.
const commande = vi.fn(() => true);
beforeEach(() => {
  commande.mockClear();
  Object.defineProperty(document, "execCommand", {
    configurable: true,
    value: commande,
  });
  Object.defineProperty(HTMLElement.prototype, "innerText", {
    configurable: true,
    get(this: HTMLElement) {
      return this.textContent;
    },
  });
});
afterEach(() => {
  Reflect.deleteProperty(document, "execCommand");
  Reflect.deleteProperty(HTMLElement.prototype, "innerText");
});

async function ouvrir(initial = "<p>Bonjour <b>Zoé</b></p>") {
  const changer = vi.fn();
  const view = render(() => <Editeur initial={initial} changer={changer} />);
  const corps = await view.findByRole("textbox", {
    name: "Contenu du message",
  });
  return { view, changer, corps };
}

it("reprend le contenu du brouillon et publie chaque saisie en HTML et en texte", async () => {
  const { changer, corps } = await ouvrir();
  expect(corps.innerHTML).toBe("<p>Bonjour <b>Zoé</b></p>");
  expect(corps.getAttribute("contenteditable")).toBe("true");
  expect(corps.getAttribute("aria-multiline")).toBe("true");
  expect(changer).not.toHaveBeenCalled();
  corps.innerHTML = "<ul><li>un</li></ul>";
  fireEvent.input(corps);
  expect(changer.mock.calls).toEqual([["<ul><li>un</li></ul>", "un"]]);
});

it("met en forme par les commandes d’édition du navigateur", async () => {
  const { view, changer, corps } = await ouvrir("");
  const outils = view.getByRole("toolbar", { name: "Mise en forme" });
  // Le clic sur une commande ne retire pas la sélection du texte.
  expect(fireEvent.mouseDown(outils)).toBe(false);
  for (const [nom, attendue] of [
    ["Gras", ["bold", false, undefined]],
    ["Italique", ["italic", false, undefined]],
    ["Liste à puces", ["insertUnorderedList", false, undefined]],
    ["Liste numérotée", ["insertOrderedList", false, undefined]],
    ["Citation", ["formatBlock", false, "blockquote"]],
    ["Fin de citation", ["outdent", false, undefined]],
  ] as const) {
    commande.mockClear();
    changer.mockClear();
    (document.activeElement as HTMLElement).blur();
    commande.mockImplementationOnce(() => {
      // La commande agit sur le corps, qui a repris le focus.
      expect(document.activeElement).toBe(corps);
      corps.innerHTML = `<p>${nom}</p>`;
      return true;
    });
    fireEvent.click(view.getByRole("button", { name: nom }));
    expect(commande.mock.calls).toEqual([attendue]);
    expect(changer.mock.calls).toEqual([[`<p>${nom}</p>`, nom]]);
  }
});

it("restaure la mise en forme locale sans importer les attributs d’interface du courrier", async () => {
  const { corps } = await ouvrir(
    '<p lang="fr" data-tri="local" aria-label="Autre texte"><b>Bonjour</b></p>',
  );
  expect(corps.innerHTML).toBe('<p lang="fr"><b>Bonjour</b></p>');
});

it("crée un lien vers l’adresse demandée et renonce sans adresse", async () => {
  const { view, changer } = await ouvrir("");
  const demande = vi.spyOn(window, "prompt");
  const lier = (reponse: string | null) => {
    commande.mockClear();
    demande.mockReturnValueOnce(reponse);
    fireEvent.click(view.getByRole("button", { name: "Lien" }));
    return commande.mock.calls;
  };
  expect(lier(" exemple.test/plan ")).toEqual([
    ["createLink", false, "https://exemple.test/plan"],
  ]);
  expect(demande).toHaveBeenLastCalledWith("Adresse du lien");
  expect(lier("HTTP://exemple.test")).toEqual([
    ["createLink", false, "HTTP://exemple.test"],
  ]);
  expect(lier("https://exemple.test/a")).toEqual([
    ["createLink", false, "https://exemple.test/a"],
  ]);
  expect(lier("mailto:zoe@exemple.test")).toEqual([
    ["createLink", false, "mailto:zoe@exemple.test"],
  ]);
  expect(changer).toHaveBeenCalledTimes(4);
  expect(lier(null)).toEqual([]);
  expect(lier("   ")).toEqual([]);
  expect(changer).toHaveBeenCalledTimes(4);
  demande.mockRestore();
});
