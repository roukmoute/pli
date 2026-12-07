import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import type { PieceRecue } from "../sync/lecture";
import { PiecesRecues } from "./PiecesRecues";

// jsdom fournit HTMLDialogElement sans l’ouverture modale du navigateur.
beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const PDF: PieceRecue = {
  nom: "plan à jour.pdf",
  mime: "application/pdf",
  taille: 6,
  partie: "2",
  servi: "application/pdf",
};
const PAGE: PieceRecue = {
  nom: "page.html",
  mime: "text/html",
  taille: 40,
  partie: "3",
  servi: "application/octet-stream",
};
const PHOTO: PieceRecue = {
  nom: null,
  mime: "image/png",
  taille: 4,
  partie: "4.1",
  servi: "image/png",
};
const NOTE: PieceRecue = {
  nom: "note.txt",
  mime: "text/plain",
  taille: 7,
  partie: "5",
  servi: "text/plain; charset=utf-8",
};
// Copie gardée sur l’appareil avant que le serveur ne désigne les parties.
const ANCIENNE: PieceRecue = {
  nom: "ancien.pdf",
  mime: "application/pdf",
  taille: 3,
};

// Réponse dont le test livre les morceaux un à un. Une annulation l’interrompt.
function flux() {
  let source!: ReadableStreamDefaultController<Uint8Array>;
  const corps = new ReadableStream<Uint8Array>({
    start(controle) {
      source = controle;
    },
  });
  const appel = vi.fn((_url: string, init?: RequestInit) => {
    init?.signal?.addEventListener("abort", () =>
      source.error(new DOMException("Arrêt", "AbortError")),
    );
    return Promise.resolve(new Response(corps));
  });
  vi.stubGlobal("fetch", appel);
  return {
    appel,
    livrer: (texte: string) => source.enqueue(new TextEncoder().encode(texte)),
    finir: () => source.close(),
  };
}

function afficher(pieces: PieceRecue[]) {
  const urls = vi.fn((_fichier: Blob) => "blob:piece");
  const liberer = vi.fn();
  vi.stubGlobal(
    "URL",
    Object.assign(URL, { createObjectURL: urls, revokeObjectURL: liberer }),
  );
  const vue = render(() => <PiecesRecues id="1-1-3" pieces={pieces} />);
  const ligne = (nom: string) =>
    vue.getByText(nom).closest("li") as HTMLElement;
  return { vue, urls, liberer, ligne };
}

it("ne télécharge rien avant la demande et propose l’aperçu des seuls formats inertes", () => {
  const appel = vi.fn();
  vi.stubGlobal("fetch", appel);
  const { vue, ligne } = afficher([PDF, PAGE, PHOTO, NOTE, ANCIENNE]);
  expect(vue.getByRole("list", { name: "Pièces du courrier" })).toBeTruthy();
  expect(ligne("plan à jour.pdf").textContent).toContain(
    "application/pdf · 6 o",
  );
  const commandes = (nom: string) =>
    within(ligne(nom))
      .queryAllByRole("button")
      .map((b) => b.getAttribute("aria-label"));
  expect(commandes("plan à jour.pdf")).toEqual([
    "Télécharger plan à jour.pdf",
    "Aperçu plan à jour.pdf",
  ]);
  expect(commandes("page.html")).toEqual(["Télécharger page.html"]);
  expect(commandes("Pièce jointe")).toEqual([
    "Télécharger Pièce jointe",
    "Aperçu Pièce jointe",
  ]);
  expect(commandes("note.txt")).toEqual([
    "Télécharger note.txt",
    "Aperçu note.txt",
  ]);
  expect(commandes("ancien.pdf")).toEqual([]);
  expect(appel).not.toHaveBeenCalled();
});

it("télécharge en flux, annonce l’avancement puis enregistre le fichier sous son nom", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const reponse = flux();
  const { vue, urls, liberer, ligne } = afficher([PDF]);
  const clic = vi.spyOn(HTMLAnchorElement.prototype, "click");
  const telecharger = vue.getByRole("button", {
    name: "Télécharger plan à jour.pdf",
  });
  fireEvent.click(telecharger);
  const avancement = (await vue.findByRole("progressbar", {
    name: "Téléchargement de plan à jour.pdf",
  })) as HTMLProgressElement;
  expect(reponse.appel.mock.calls[0][0]).toBe("/api/v1/messages/1-1-3/parts/2");
  expect([avancement.value, avancement.max]).toEqual([0, 6]);
  // Une seconde demande pendant la lecture n’en lance pas une autre.
  fireEvent.click(telecharger);
  reponse.livrer("%PDF");
  await waitFor(() => expect(avancement.value).toBe(4));
  reponse.livrer("-1");
  await waitFor(() => expect(avancement.value).toBe(6));
  reponse.finir();
  await waitFor(() => expect(clic).toHaveBeenCalledTimes(1));
  expect(reponse.appel).toHaveBeenCalledTimes(1);
  const fichier = urls.mock.calls[0][0];
  expect(fichier.type).toBe("application/pdf");
  expect(await fichier.text()).toBe("%PDF-1");
  const lien = clic.mock.contexts[0] as HTMLAnchorElement;
  expect([lien.download, lien.href]).toEqual(["plan à jour.pdf", "blob:piece"]);
  await waitFor(() => expect(vue.queryByRole("progressbar")).toBeNull());
  expect(within(ligne("plan à jour.pdf")).queryByRole("alert")).toBeNull();
  // L’adresse du fichier est libérée une fois le téléchargement parti.
  expect(liberer).not.toHaveBeenCalled();
  vi.advanceTimersByTime(60_000);
  expect(liberer).toHaveBeenCalledWith("blob:piece");
});

it("annule un téléchargement en cours sans annoncer d’échec", async () => {
  const reponse = flux();
  const { vue, urls } = afficher([PDF]);
  fireEvent.click(
    vue.getByRole("button", { name: "Télécharger plan à jour.pdf" }),
  );
  reponse.livrer("%PDF");
  fireEvent.click(
    await vue.findByRole("button", {
      name: "Annuler le téléchargement de plan à jour.pdf",
    }),
  );
  await waitFor(() => expect(vue.queryByRole("progressbar")).toBeNull());
  expect(vue.queryByRole("alert")).toBeNull();
  expect(urls).not.toHaveBeenCalled();
});

it("annonce une pièce que la messagerie ne rend pas, puis la retélécharge", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(
        { code: "courrier_introuvable", message: "Introuvable." },
        { status: 404 },
      ),
    ),
  );
  const { vue, ligne } = afficher([PDF, PAGE]);
  fireEvent.click(vue.getByRole("button", { name: "Télécharger page.html" }));
  const alerte = await within(ligne("page.html")).findByRole("alert");
  expect(alerte.textContent).toBe("La messagerie n’a pas rendu cette pièce.");
  expect(within(ligne("plan à jour.pdf")).queryByRole("alert")).toBeNull();
  const reponse = flux();
  fireEvent.click(vue.getByRole("button", { name: "Télécharger page.html" }));
  reponse.finir();
  await waitFor(() => expect(vue.queryByRole("alert")).toBeNull());
});

it("montre l’aperçu d’une image ou d’un texte dans un cadre sans droits, celui d’un PDF dans un cadre ordinaire", async () => {
  for (const [piece, nom, isole] of [
    [PHOTO, "Pièce jointe", true],
    [NOTE, "note.txt", true],
    [PDF, "plan à jour.pdf", false],
  ] as const) {
    const reponse = flux();
    const { vue, liberer, urls } = afficher([piece]);
    fireEvent.click(vue.getByRole("button", { name: `Aperçu ${nom}` }));
    reponse.livrer("données");
    reponse.finir();
    const dialogue = await vue.findByRole("dialog", { name: nom });
    const cadre = within(dialogue).getByTitle(`Aperçu de ${nom}`);
    expect(cadre.getAttribute("src")).toBe("blob:piece");
    expect(cadre.hasAttribute("sandbox")).toBe(isole);
    expect(cadre.getAttribute("sandbox")).toBe(isole ? "" : null);
    expect(urls.mock.calls[0][0].type).toBe(piece.servi);
    fireEvent.click(
      within(dialogue).getByRole("button", { name: "Fermer l’aperçu" }),
    );
    await waitFor(() => expect(vue.queryByRole("dialog")).toBeNull());
    expect(liberer).toHaveBeenCalledWith("blob:piece");
    vue.unmount();
  }
});
