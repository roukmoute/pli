import { fireEvent, render } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Editeur, { type Inserer } from "./Editeur";
import { texteEnHtml } from "./texte";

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

it("reprend le passage choisi, sauf si un autre champ a déjà le focus", async () => {
  const ouvrirSur = (curseur: { debut: number; fin: number }) =>
    render(() => (
      <Editeur initial="<p>Entendu.</p>" changer={vi.fn()} curseur={curseur} />
    )).findByRole("textbox", { name: "Contenu du message" });
  const corps = await ouvrirSur({ debut: 1, fin: 8 });
  expect(document.activeElement).toBe(corps);
  expect(window.getSelection()?.toString()).toBe("Entendu");
  // Un champ choisi pendant le chargement de l’éditeur n’est pas dérangé.
  const champ = document.createElement("input");
  document.body.append(champ);
  champ.focus();
  const second = await ouvrirSur({ debut: 1, fin: 1 });
  expect(second).not.toBe(corps);
  expect(document.activeElement).toBe(champ);
  champ.remove();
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

it("insère un modèle au dernier curseur du corps, à la fin sans curseur, ou à la place de tout", async () => {
  let inserer!: Inserer;
  const changer = vi.fn();
  const view = render(() => (
    <Editeur
      initial="<p>Bonjour Zoé</p>"
      changer={changer}
      inserer={(fonction) => {
        inserer = fonction;
      }}
    />
  ));
  const corps = await view.findByRole("textbox", {
    name: "Contenu du message",
  });
  // Sans curseur dans le corps, le modèle s’ajoute à la fin.
  inserer({ texte: "", html: "<p>Merci.</p>" }, false);
  expect(corps.innerHTML).toBe("<p>Bonjour Zoé</p><p>Merci.</p>");
  expect(changer).toHaveBeenLastCalledWith(corps.innerHTML, corps.textContent);
  // Le curseur posé après « Bonjour » est gardé, même si le focus part ailleurs.
  const texte = corps.querySelector("p")?.firstChild as Text;
  document.getSelection()?.collapse(texte, "Bonjour".length);
  document.dispatchEvent(new Event("selectionchange"));
  document.getSelection()?.removeAllRanges();
  inserer({ texte: "et bienvenue", html: "" }, false);
  expect(corps.innerHTML).toBe("<p>Bonjouret bienvenue Zoé</p><p>Merci.</p>");
  // Un modèle sans HTML garde ses lignes, sans que son texte soit lu comme du HTML.
  inserer({ texte: "Ligne 1\nLigne <2> & fin", html: "" }, true);
  expect(corps.innerHTML).toBe("Ligne 1<br>Ligne &lt;2&gt; &amp; fin");
  inserer(
    {
      texte: "",
      html: '<p onclick="voler()">Propre</p><script>voler()</script>',
    },
    true,
  );
  expect(corps.innerHTML).toBe("<p>Propre</p>");
  // Un curseur posé hors du corps n’est pas retenu.
  const ailleurs = document.body.appendChild(document.createElement("p"));
  ailleurs.textContent = "ailleurs";
  document.getSelection()?.collapse(ailleurs.firstChild as Text, 2);
  document.dispatchEvent(new Event("selectionchange"));
  inserer({ texte: "", html: "<p>Fin</p>" }, false);
  expect(corps.innerHTML).toBe("<p>Propre</p><p>Fin</p>");
  expect(ailleurs.textContent).toBe("ailleurs");
  ailleurs.remove();
});

it("garde le curseur du corps quand la sélection passe ailleurs, dans la liste des modèles", async () => {
  let inserer!: Inserer;
  const view = render(() => (
    <Editeur
      initial="<p>Bonjour Zoé</p>"
      changer={vi.fn()}
      inserer={(fonction) => {
        inserer = fonction;
      }}
    />
  ));
  const corps = await view.findByRole("textbox", {
    name: "Contenu du message",
  });
  const texte = corps.querySelector("p")?.firstChild as Text;
  document.getSelection()?.collapse(texte, "Bonjour".length);
  document.dispatchEvent(new Event("selectionchange"));
  // Le clic sur un modèle déplace la sélection hors du corps.
  const liste = document.body.appendChild(document.createElement("p"));
  liste.textContent = "Relance";
  document.getSelection()?.collapse(liste.firstChild as Text, 3);
  document.dispatchEvent(new Event("selectionchange"));
  inserer({ texte: " et bienvenue", html: "" }, false);
  expect(corps.innerHTML).toBe("<p>Bonjour et bienvenue Zoé</p>");
  expect(liste.textContent).toBe("Relance");
  liste.remove();
});

it("convertit le texte d’un modèle en HTML échappé, ligne à ligne", () => {
  expect(texteEnHtml("a\nb")).toBe("a<br>b");
  expect(texteEnHtml("<b>&</b>")).toBe("&lt;b&gt;&amp;&lt;/b&gt;");
  expect(texteEnHtml("")).toBe("");
});

it("ne montre la barre de mise en forme que si la rédaction la demande", async () => {
  const [outils, montrer] = createSignal(false);
  const view = render(() => (
    <Editeur initial="" changer={vi.fn()} outils={outils} />
  ));
  await view.findByRole("textbox", { name: "Contenu du message" });
  const barre = view.container.querySelector<HTMLElement>('[role="toolbar"]');
  expect(barre?.hidden).toBe(true);
  montrer(true);
  flush();
  expect(barre?.hidden).toBe(false);
});
