import { createRouter, useNavigate } from "@solidjs/router";
import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { expect, it, vi } from "vitest";
import donnees from "../../tests/expediteur-tri.json";
import { creerLectures } from "../sync/lecture";
import { creerTri } from "../sync/tri";
import type { Expediteur, ListeTri } from "../sync/tri-api";
import EcranTri, { AnnonceTriTermine, PageNouveauxExpediteurs } from "./Tri";

const atelier = donnees as Expediteur;
const catalogue = (expediteurs: Expediteur[], suite: string | null = null) =>
  Response.json({ compte: 3, revision: 1, expediteurs, suite });
function ouvrir(mode: ListeTri, requete: ReturnType<typeof vi.fn>) {
  vi.stubGlobal("fetch", requete);
  const tri = creerTri(3, vi.fn());
  const lectures = creerLectures(vi.fn());
  return render(() =>
    mode === "attente" ? (
      <EcranTri
        mode="attente"
        tri={tri}
        lectures={lectures}
        repondre={vi.fn()}
      />
    ) : (
      <EcranTri mode="historique" tri={tri} lectures={lectures} />
    ),
  );
}
const acceptee = {
  adresse: atelier.adresse,
  etat: "accepte",
  destination: "flux",
  revision: 2,
  date_decision: 200,
};

it("identifie l’expéditeur, conserve l’entrée après un échec et affiche le choix concurrent révisable", async () => {
  const source = vi
    .fn()
    .mockResolvedValueOnce(catalogue([atelier]))
    .mockRejectedValueOnce(new Error("Hors ligne"))
    .mockResolvedValueOnce(
      Response.json(
        { compte: 3, revision_compte: 7, decision: acceptee },
        { status: 409 },
      ),
    )
    .mockResolvedValueOnce(
      Response.json({
        compte: 3,
        revision_compte: 8,
        decision: { ...acceptee, etat: "refuse", revision: 3 },
      }),
    );
  const vue = ouvrir("attente", source);
  const ligne = within(
    await vue.findByRole("article", { name: atelier.adresse }),
  );
  expect(ligne.getByRole("heading", { name: "L’Atelier" })).toBeInstanceOf(
    HTMLElement,
  );
  expect(ligne.getByText(atelier.adresse)).toBeInstanceOf(HTMLElement);
  expect(ligne.getByText("Nouvelles du verger")).toBeInstanceOf(HTMLElement);
  expect(ligne.getByText("Lettre de mai")).toBeInstanceOf(HTMLElement);
  // La flèche de « Oui » propose les trois destinations ; un choix accepte aussitôt.
  const fleche = ligne.getByRole("button", { name: "Accepter vers" });
  expect(fleche.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(fleche);
  const menu = within(
    await ligne.findByRole("group", { name: "Accepter vers" }),
  );
  expect(fleche.getAttribute("aria-expanded")).toBe("true");
  expect(
    menu
      .getByRole("button", { name: "Réception" })
      .getAttribute("aria-current"),
  ).toBe("true");
  expect(
    menu.getByRole("button", { name: "Flux" }).getAttribute("aria-current"),
  ).toBeNull();
  fireEvent.click(menu.getByRole("button", { name: "Justificatifs" }));
  expect((await vue.findByRole("alert")).textContent).toContain(
    atelier.adresse,
  );
  expect(JSON.parse(source.mock.calls[1][1].body)).toMatchObject({
    destination: "justificatifs",
  });
  expect(vue.queryByRole("group")).toBeNull();
  fireEvent.click(await vue.findByRole("button", { name: "Non" }));
  await vue.findByText(/Une autre décision a été enregistrée/);
  const avis = within(vue.getByRole("alert"));
  expect(avis.getByText(/Une autre décision/).textContent).toContain("Flux");
  expect(vue.queryByRole("article")).toBeNull();
  // L’avis reprend les commandes de l’historique, sa destination en cours marquée.
  fireEvent.click(avis.getByRole("button", { name: "Accepter vers" }));
  expect(
    (await avis.findByRole("button", { name: "Flux" })).getAttribute(
      "aria-current",
    ),
  ).toBe("true");
  fireEvent.click(avis.getByRole("button", { name: "Refuser" }));
  await waitFor(() => expect(vue.queryByRole("alert")).toBeNull());
  expect(JSON.parse(source.mock.lastCall?.[1].body)).toMatchObject({
    decision: "refuse",
    revision_attendue: 2,
  });
  expect(vue.getByText("Aucun nouvel expéditeur à trier.")).toBeInstanceOf(
    HTMLElement,
  );
});

it("replie le menu de la flèche quand le focus part ailleurs", async () => {
  const decidee = { ...atelier, ...acceptee } as Expediteur;
  const source = vi.fn().mockResolvedValueOnce(catalogue([decidee]));
  const vue = ouvrir("historique", source);
  const ligne = within(
    await vue.findByRole("article", { name: atelier.adresse }),
  );
  const fleche = ligne.getByRole("button", { name: "Accepter vers" });
  const menu = () => ligne.queryByRole("group", { name: "Accepter vers" });
  fireEvent.click(fleche);
  flush();
  const ouvert = menu();
  if (!ouvert) throw Error("Menu de la flèche absent.");
  const flux = within(ouvert).getByRole("button", { name: "Flux" });
  // Le focus passe de la flèche au menu, ou quitte la page : il reste ouvert.
  fireEvent.focusOut(fleche, { relatedTarget: flux });
  fireEvent.focusOut(flux, { relatedTarget: null });
  flush();
  expect(menu()).toBe(ouvert);
  // Parti ailleurs, il se replie.
  fireEvent.focusOut(flux, { relatedTarget: document.body });
  flush();
  expect(menu()).toBeNull();
});

it("reprend le chargement de l’historique et permet de parcourir les lettres puis les adresses", async () => {
  const sansNom = { ...atelier.messages[0], nom: null, objet: "" };
  const entree = {
    ...atelier,
    etat: "refuse" as const,
    messages: [sansNom],
    suivant: { uid: 13, generation: 7 },
  };
  const autre = {
    ...atelier,
    ...acceptee,
    adresse: "verger@recette.test",
    messages: [],
  } as Expediteur;
  const source = vi
    .fn()
    .mockRejectedValueOnce(new Error("Hors ligne"))
    .mockResolvedValueOnce(catalogue([entree], entree.adresse))
    .mockResolvedValueOnce(
      Response.json({ messages: [atelier.messages[1]], suivant: null }),
    )
    .mockResolvedValueOnce(catalogue([autre]));
  const vue = ouvrir("historique", source);
  fireEvent.click(within(await vue.findByRole("alert")).getByRole("button"));
  const article = await vue.findByRole("article", { name: entree.adresse });
  const ligne = within(article);
  expect(ligne.getByRole("heading", { name: entree.adresse })).toBeInstanceOf(
    HTMLElement,
  );
  expect(ligne.getByText("Refusé")).toBeInstanceOf(HTMLElement);
  fireEvent.click(ligne.getByText("Messages de cet expéditeur"));
  const details = article.querySelector("details");
  if (!details) throw new Error("Historique absent");
  const lettres = within(details);
  fireEvent.click(
    lettres.getByRole("button", { name: "Afficher les messages suivants" }),
  );
  await waitFor(() =>
    expect(source.mock.calls.map(([url]) => url)).toContain(
      "/api/v1/screener/messages?adresse=atelier%40recette.test&avant=13&generation=7",
    ),
  );
  await vue.findByText("Lettre de mars");
  expect(details.isConnected).toBe(true);
  expect(await lettres.findByText("Lettre de mars")).toBeInstanceOf(
    HTMLElement,
  );
  expect(lettres.queryByRole("button")).toBeNull();
  fireEvent.click(
    vue.getByRole("button", { name: "Afficher les expéditeurs suivants" }),
  );
  const seconde = within(
    await vue.findByRole("article", { name: autre.adresse }),
  );
  expect(seconde.getByText("Flux", { selector: "p" })).toBeInstanceOf(
    HTMLElement,
  );
  fireEvent.click(seconde.getByText("Messages de cet expéditeur"));
  expect(seconde.getByText("Aucun message encore présent.")).toBeInstanceOf(
    HTMLElement,
  );
  expect(vue.queryByText("Afficher les expéditeurs suivants")).toBeNull();
});

it("présente l’historique vide et permet de fermer un avis de concurrence", async () => {
  const source = vi.fn().mockResolvedValueOnce(catalogue([]));
  const vide = ouvrir("historique", source);
  expect(await vide.findByText("Aucune décision enregistrée.")).toBeInstanceOf(
    HTMLElement,
  );
  // Le guide est proposé sur la page des expéditeurs en attente.
  expect(vide.queryByRole("link", { name: "Guide du tri" })).toBeNull();
  expect(vide.queryByRole("link", { name: "Historique du tri" })).toBeNull();
  expect(vide.queryByText("Recevoir leurs messages ?")).toBeNull();
  vide.unmount();
  source.mockResolvedValueOnce(catalogue([atelier])).mockResolvedValueOnce(
    Response.json(
      {
        compte: 3,
        revision_compte: 5,
        decision: { ...acceptee, etat: "refuse" },
      },
      { status: 409 },
    ),
  );
  const vue = ouvrir("attente", source);
  expect(
    vue.getByRole("link", { name: "Guide du tri" }).getAttribute("href"),
  ).toBe("/formation");
  vue.getByText("Recevoir leurs messages ?");
  expect(
    vue.getByRole("link", { name: "Historique du tri" }).getAttribute("href"),
  ).toBe("/historique-du-tri");
  fireEvent.click(await vue.findByRole("button", { name: "Oui" }));
  const avis = within(await vue.findByRole("alert"));
  expect(avis.getByText(/Une autre décision/).textContent).toContain("Refusé");
  fireEvent.click(avis.getByRole("button", { name: "Fermer l’avis" }));
  await waitFor(() => expect(vue.queryByRole("alert")).toBeNull());
});

it("avance au titre suivant puis au titre de page lors du tri au clavier", async () => {
  const autre = { ...atelier, adresse: "bois@recette.test" };
  const accepteePour = (adresse: string) =>
    Response.json({
      compte: 3,
      revision_compte: 9,
      decision: { ...acceptee, adresse },
    });
  const source = vi
    .fn()
    .mockResolvedValueOnce(catalogue([atelier, autre]))
    .mockResolvedValueOnce(accepteePour(atelier.adresse))
    .mockResolvedValueOnce(accepteePour(autre.adresse));
  const vue = ouvrir("attente", source);
  const titre = vue.getByRole("heading", { name: "Nouveaux expéditeurs" });
  const premier = await vue.findByRole("article", { name: atelier.adresse });
  const second = within(vue.getByRole("article", { name: autre.adresse }));
  const suivant = second.getByRole("heading");
  const focus = vi.spyOn(suivant, "focus");
  fireEvent.click(within(premier).getByRole("button", { name: "Oui" }));
  expect(document.activeElement).toBe(suivant);
  expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  // « Oui » seul accepte vers la Réception.
  expect(JSON.parse(source.mock.calls[1][1].body)).toMatchObject({
    decision: "accepte",
    destination: "reception",
  });
  fireEvent.click(second.getByRole("button", { name: "Non" }));
  expect(document.activeElement).toBe(titre);
  await vue.findByText("Aucun nouvel expéditeur à trier.");
});

it("garde la page en cache en cas de coupure et reprend la pagination qui a échoué", async () => {
  const adresse = atelier.adresse;
  const source = vi
    .fn()
    .mockResolvedValueOnce(catalogue([atelier], adresse))
    .mockRejectedValueOnce(new Error("Actualisation interrompue"))
    .mockResolvedValueOnce(catalogue([atelier], adresse))
    .mockRejectedValueOnce(new Error("Pagination interrompue"))
    .mockResolvedValueOnce(
      catalogue([{ ...atelier, adresse: "verger@recette.test" }]),
    );
  vi.stubGlobal("fetch", source);
  const tri = creerTri(3, vi.fn());
  await tri.historique.charger();
  const lectures = creerLectures(vi.fn());
  const vue = render(() => (
    <EcranTri tri={tri} mode="historique" lectures={lectures} />
  ));
  expect(
    vue.getByRole("heading", { name: "Historique du tri" }),
  ).toBeInstanceOf(HTMLElement);
  await vue.findByRole("alert");
  expect(vue.getByRole("article", { name: adresse })).toBeInstanceOf(
    HTMLElement,
  );
  fireEvent.click(within(vue.getByRole("alert")).getByRole("button"));
  await waitFor(() => expect(vue.queryByRole("alert")).toBeNull());
  fireEvent.click(
    vue.getByRole("button", { name: "Afficher les expéditeurs suivants" }),
  );
  const avis = await vue.findByRole("alert");
  fireEvent.click(within(avis).getByRole("button"));
  await vue.findByRole("article", { name: "verger@recette.test" });
  expect(source.mock.calls.slice(-2).map(([url]) => url)).toEqual(
    Array(2).fill(
      "/api/v1/screener/historique?details=true&apres=atelier%40recette.test",
    ),
  );
});

it("annonce le chargement initial et accepte le choix révisé depuis l’avis", async () => {
  let finir!: (r: Response) => void;
  const source = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finir = resolve;
        }),
    )
    .mockResolvedValueOnce(
      Response.json(
        {
          compte: 3,
          revision_compte: 5,
          decision: { ...acceptee, etat: "refuse" },
        },
        { status: 409 },
      ),
    )
    .mockResolvedValueOnce(
      Response.json({
        compte: 3,
        revision_compte: 6,
        decision: { ...acceptee, revision: 3 },
      }),
    );
  const vue = ouvrir("attente", source);
  expect(vue.getByRole("status").textContent).toBe(
    "Chargement des expéditeurs…",
  );
  await waitFor(() => expect(source).toHaveBeenCalledTimes(1));
  finir(catalogue([atelier]));
  fireEvent.click(await vue.findByRole("button", { name: "Non" }));
  const avis = within(await vue.findByRole("alert"));
  fireEvent.click(avis.getByRole("button", { name: "Accepter" }));
  await waitFor(() => expect(vue.queryByRole("alert")).toBeNull());
  expect(JSON.parse(source.mock.lastCall?.[1].body)).toMatchObject({
    decision: "accepte",
    revision_attendue: 2,
  });
});

it("replie le menu des destinations par Échap ou quand le focus le quitte", async () => {
  const vue = ouvrir(
    "attente",
    vi.fn().mockResolvedValueOnce(catalogue([atelier])),
  );
  const ligne = within(
    await vue.findByRole("article", { name: atelier.adresse }),
  );
  const fleche = ligne.getByRole("button", { name: "Accepter vers" });
  fireEvent.click(fleche);
  const menu = await ligne.findByRole("group");
  const reception = within(menu).getByRole("button", { name: "Réception" });
  // Échap replie le menu et rend le focus à la flèche ; une autre touche n’y fait rien.
  expect(fireEvent.keyDown(reception, { key: "Enter" })).toBe(true);
  expect(ligne.getByRole("group")).toBe(menu);
  expect(fireEvent.keyDown(reception, { key: "Escape" })).toBe(false);
  await waitFor(() => expect(ligne.queryByRole("group")).toBeNull());
  expect(document.activeElement).toBe(fleche);
  expect(fleche.getAttribute("aria-expanded")).toBe("false");
  // Menu replié, Échap sur la flèche ne fait rien.
  expect(fireEvent.keyDown(fleche, { key: "Escape" })).toBe(true);
  // Le focus passé à un choix du menu le garde ouvert ; parti ailleurs, il le replie.
  fireEvent.click(fleche);
  const ouvert = await ligne.findByRole("group");
  const flux = within(ouvert).getByRole("button", { name: "Flux" });
  fireEvent.focusOut(fleche, { relatedTarget: flux });
  expect(ligne.getByRole("group")).toBe(ouvert);
  fireEvent.focusOut(flux, { relatedTarget: null });
  expect(ligne.getByRole("group")).toBe(ouvert);
  fireEvent.focusOut(flux, {
    relatedTarget: vue.getByRole("heading", { level: 1 }),
  });
  await waitFor(() => expect(ligne.queryByRole("group")).toBeNull());
  // Un second clic sur la flèche replie aussi le menu.
  fireEvent.click(fleche);
  await ligne.findByRole("group");
  fireEvent.click(fleche);
  await waitFor(() => expect(ligne.queryByRole("group")).toBeNull());
});

it("déplie la lettre sous la ligne sans la marquer lue, puis la replie", async () => {
  const source = vi.fn(async (url: string) => {
    if (url === "/api/v1/messages/1-1-20")
      return Response.json({
        etat: "disponible",
        contenu: { html: "<p>Bonjour du verger</p>", images: [], pieces: [] },
      });
    return catalogue([atelier]);
  });
  const vue = ouvrir("attente", source);
  const article = await vue.findByRole("article", { name: atelier.adresse });
  const ligne = within(article);
  const lettre = ligne.getByRole("button", {
    name: "Lettre de mai Nouvelles du verger",
  });
  const apercu = document.getElementById(
    lettre.getAttribute("aria-controls") ?? "",
  );
  expect(apercu?.hidden).toBe(true);
  expect(lettre.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(lettre);
  const corps = (await ligne.findByTitle(
    "Contenu du message",
  )) as HTMLIFrameElement;
  expect(corps.srcdoc).toContain("Bonjour du verger");
  expect(lettre.getAttribute("aria-expanded")).toBe("true");
  expect(apercu?.hidden).toBe(false);
  expect(source.mock.calls.map(([url]) => url)).not.toContain(
    "/api/v1/messages/1-1-20/open",
  );
  fireEvent.click(lettre);
  await waitFor(() =>
    expect(ligne.queryByTitle("Contenu du message")).toBeNull(),
  );
  expect(apercu?.hidden).toBe(true);
  expect(lettre.getAttribute("aria-expanded")).toBe("false");
});

function trier(requete: ReturnType<typeof vi.fn>) {
  vi.stubGlobal("fetch", requete);
  const tri = creerTri(3, vi.fn());
  const lectures = creerLectures(vi.fn());
  const revenir = vi.fn();
  const annoncer = vi.fn();
  const vue = render(() => (
    <EcranTri
      mode="attente"
      repondre={vi.fn()}
      tri={tri}
      lectures={lectures}
      revenir={revenir}
      annoncer={annoncer}
    />
  ));
  return { vue, revenir, annoncer };
}
const decision = (adresse: string, etat = "accepte") =>
  Response.json({
    compte: 3,
    revision_compte: 9,
    decision: { ...acceptee, adresse, etat, destination: "reception" },
  });

it("rend la liste d’origine et annonce le tri une fois la dernière décision confirmée", async () => {
  const autre = { ...atelier, adresse: "bois@recette.test" };
  let confirmer!: (r: Response) => void;
  const source = vi
    .fn()
    .mockResolvedValueOnce(catalogue([atelier, autre]))
    .mockResolvedValueOnce(decision(atelier.adresse))
    .mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        confirmer = resolve;
      }),
    );
  const { vue, revenir, annoncer } = trier(source);
  expect(annoncer).toHaveBeenCalledWith(false);
  const premier = await vue.findByRole("article", { name: atelier.adresse });
  fireEvent.click(within(premier).getByRole("button", { name: "Oui" }));
  await waitFor(() => expect(source).toHaveBeenCalledTimes(2));
  const second = vue.getByRole("article", { name: autre.adresse });
  fireEvent.click(within(second).getByRole("button", { name: "Non" }));
  // Tant que le serveur n’a pas confirmé, la page attend : un échec s’y afficherait.
  await vue.findByText("Aucun nouvel expéditeur à trier.");
  expect(revenir).not.toHaveBeenCalled();
  expect(annoncer).not.toHaveBeenCalledWith(true);
  confirmer(decision(autre.adresse, "refuse"));
  await waitFor(() => expect(revenir).toHaveBeenCalledTimes(1));
  expect(annoncer).toHaveBeenLastCalledWith(true);
});

it("reste sur la page quand la dernière décision échoue, ou sans décision prise ici", async () => {
  const source = vi
    .fn()
    .mockResolvedValueOnce(catalogue([atelier]))
    .mockResolvedValueOnce(
      Response.json(
        {
          compte: 3,
          revision_compte: 5,
          decision: { ...acceptee, etat: "refuse" },
        },
        { status: 409 },
      ),
    );
  const { vue, revenir } = trier(source);
  fireEvent.click(await vue.findByRole("button", { name: "Oui" }));
  await vue.findByRole("alert");
  expect(revenir).not.toHaveBeenCalled();
  vue.unmount();
  const vide = trier(vi.fn().mockResolvedValueOnce(catalogue([])));
  await vide.vue.findByText("Aucun nouvel expéditeur à trier.");
  expect(vide.revenir).not.toHaveBeenCalled();
  // « Terminé », en haut de la page, revient à tout moment.
  const termine = vide.vue.getByRole("button", { name: "Terminé" });
  expect(
    termine.compareDocumentPosition(
      vide.vue.getByRole("heading", { level: 1 }),
    ),
  ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  fireEvent.click(termine);
  expect(vide.revenir).toHaveBeenCalledTimes(1);
});

it("garde le lien de la Réception dans l’historique, sans « Terminé » ni retour", async () => {
  const vue = ouvrir(
    "historique",
    vi.fn().mockResolvedValueOnce(catalogue([])),
  );
  await vue.findByText("Aucune décision enregistrée.");
  expect(
    vue.getByRole("link", { name: "Réception" }).getAttribute("href"),
  ).toBe("/reception");
  expect(vue.queryByRole("button", { name: "Terminé" })).toBeNull();
  const attente = ouvrir(
    "attente",
    vi.fn().mockResolvedValueOnce(catalogue([])),
  );
  await attente.findByText("Aucun nouvel expéditeur à trier.");
  expect(attente.queryByRole("link", { name: "Réception" })).toBeNull();
});

function routeur(depart: string, fetch = vi.fn(async () => catalogue([]))) {
  vi.stubGlobal("fetch", fetch);
  const tri = creerTri(3, vi.fn());
  const lectures = creerLectures(vi.fn());
  const annoncer = vi.fn();
  history.replaceState(null, "", depart);
  function Liste() {
    const naviguer = useNavigate();
    return (
      <>
        <h1>Flux</h1>
        <button
          type="button"
          onClick={() =>
            naviguer("/nouveaux-expediteurs", { state: { retour: "/flux" } })
          }
        >
          Nouveaux expéditeurs
        </button>
      </>
    );
  }
  const Routeur = createRouter({
    routes: [
      { path: "/flux", component: Liste },
      { path: "/ecrire/:id", component: () => <h1>Rédaction</h1> },
      { path: "/reception", component: () => <h1>Réception</h1> },
      {
        path: "/nouveaux-expediteurs",
        component: () => (
          <PageNouveauxExpediteurs
            tri={tri}
            lectures={lectures}
            annoncer={annoncer}
            preparer={(id) => `brouillon-${id}`}
          />
        ),
      },
    ],
  });
  return render(() => <Routeur />);
}

it("ouvre le brouillon de la bonne lettre avec le tri comme retour", async () => {
  const fetch = vi
    .fn(async () => catalogue([]))
    .mockResolvedValueOnce(catalogue([atelier]))
    .mockResolvedValueOnce(contenu())
    .mockResolvedValueOnce(decision(atelier.adresse));
  const vue = routeur("/nouveaux-expediteurs", fetch);
  fireEvent.click(await vue.findByRole("button", { name: /Lettre de mai/ }));
  await vue.findByTitle("Contenu du message");
  fireEvent.click(await vue.findByRole("button", { name: "Répondre" }));
  await vue.findByRole("heading", { name: "Rédaction" });
  expect(window.location.pathname).toBe("/ecrire/brouillon-1-1-20");
  expect(history.state.retour).toBe("/nouveaux-expediteurs");
});

it("revient par « Terminé » à la liste d’où la page a été ouverte", async () => {
  const vue = routeur("/flux");
  fireEvent.click(
    await vue.findByRole("button", { name: "Nouveaux expéditeurs" }),
  );
  fireEvent.click(await vue.findByRole("button", { name: "Terminé" }));
  await vue.findByRole("heading", { name: "Flux" });
  expect(window.location.pathname).toBe("/flux");
});

it("rejoint la Réception par « Terminé » après une arrivée directe", async () => {
  // Deux entrées connues, quel que soit l’historique laissé par les autres tests.
  history.pushState(null, "", "/avant");
  history.pushState(null, "", "/nouveaux-expediteurs");
  const vue = routeur("/nouveaux-expediteurs");
  fireEvent.click(await vue.findByRole("button", { name: "Terminé" }));
  await vue.findByRole("heading", { name: "Réception" });
  expect(window.location.pathname).toBe("/reception");
  // La Réception a pris la place de la page : revenir en arrière ne la rouvre pas.
  history.back();
  await waitFor(() => expect(window.location.pathname).toBe("/avant"));
});

it("annonce le tri terminé dans une bulle qui se ferme", () => {
  const fermer = vi.fn();
  const vue = render(() => <AnnonceTriTermine fermer={fermer} />);
  expect(vue.getByRole("status").textContent).toBe(
    "Tous les nouveaux expéditeurs sont triés.",
  );
  fireEvent.click(vue.getByRole("button", { name: "Fermer l’annonce" }));
  expect(fermer).toHaveBeenCalledTimes(1);
});

function enAttente(source: ReturnType<typeof vi.fn>) {
  vi.stubGlobal("fetch", source);
  const tri = creerTri(3, vi.fn());
  const lectures = creerLectures(vi.fn());
  const repondre = vi.fn();
  const revenir = vi.fn();
  const vue = render(() => (
    <EcranTri
      mode="attente"
      tri={tri}
      lectures={lectures}
      boite="bureau@recette.test"
      repondre={repondre}
      revenir={revenir}
    />
  ));
  const dialogue = vue.container.querySelector("dialog") as HTMLDialogElement;
  dialogue.showModal = () => {
    dialogue.open = true;
  };
  dialogue.close = () => {
    dialogue.open = false;
  };
  const cliquer = async (name: string) => {
    fireEvent.click(await vue.findByRole("button", { name }));
  };
  return { vue, tri, lectures, repondre, revenir, dialogue, cliquer };
}

const confirmerVidage = "Tout mettre à la Corbeille";
const operation = (etat: string) =>
  Response.json({
    revision: 3,
    etat,
    id: "op",
    type: "corbeille",
    resultats: [{ id: "tri/3/1", etat: "confirme" }],
  });

it("retient la boîte et la révision confirmées sur toutes les pages et attend la fin du déplacement", async () => {
  let terminer!: (r: Response) => void;
  const source = vi
    .fn()
    .mockResolvedValueOnce(catalogue([atelier], "autre"))
    .mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        terminer = resolve;
      }),
    )
    .mockResolvedValueOnce(catalogue([]));
  const { vue, tri, dialogue, cliquer, revenir } = enAttente(source);
  await cliquer("Tout vider…");
  expect(dialogue.open).toBe(true);
  expect(dialogue.textContent).toContain("bureau@recette.test");
  await cliquer("Retour au tri");
  expect(dialogue.open).toBe(false);
  expect(source).toHaveBeenCalledTimes(1);
  await cliquer("Tout vider…");
  tri.attente.corriger((c) => ({ ...c, revision: 2 }));
  flush();
  await cliquer(confirmerVidage);
  expect(dialogue.open).toBe(false);
  await vue.findByText("Déplacement vers la Corbeille…");
  expect((vue.getByText("Tout vider…") as HTMLButtonElement).disabled).toBe(
    true,
  );
  expect(source.mock.calls[1][0]).toBe("/api/v1/operations");
  expect(JSON.parse(source.mock.calls[1][1].body)).toMatchObject({
    type: "corbeille",
    vue: "tri",
    cibles: ["tri/3/1"],
  });
  terminer(operation("confirmee"));
  await vue.findByText("Les messages en attente ont rejoint la Corbeille.");
  expect(vue.queryByRole("article")).toBeNull();
  expect(vue.queryByText("Tout vider…")).toBeNull();
  expect(revenir).not.toHaveBeenCalled();
});

it("relit le tri si le serveur refuse le vidage, sans le rejouer", async () => {
  const source = vi
    .fn()
    .mockResolvedValueOnce(catalogue([atelier]))
    .mockResolvedValueOnce(Response.json({}, { status: 409 }))
    .mockResolvedValueOnce(catalogue([atelier]));
  const { vue, cliquer } = enAttente(source);
  await cliquer("Tout vider…");
  await cliquer(confirmerVidage);
  expect((await vue.findByRole("alert")).textContent).toMatch(
    /n’a pas pu être vidé/,
  );
  expect(
    vue.queryByText("Les messages en attente ont rejoint la Corbeille."),
  ).toBeNull();
  expect(vue.getByRole("article")).toBeTruthy();
  expect(source.mock.calls.map(([url]) => url)).toEqual([
    "/api/v1/screener?details=true",
    "/api/v1/operations",
    "/api/v1/screener?details=true",
  ]);
  await cliquer("Tout vider…");
  expect(vue.queryByRole("alert")).toBeNull();
});

function contenu() {
  return Response.json({
    etat: "disponible",
    contenu: { html: "<p>Bienvenue</p>", images: [], pieces: [] },
  });
}

async function preview() {
  let confirmer!: (r: Response) => void;
  const source = vi
    .fn()
    .mockResolvedValueOnce(catalogue([atelier]))
    .mockResolvedValueOnce(contenu())
    .mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        confirmer = resolve;
      }),
    );
  const options = enAttente(source);
  await options.cliquer("Lettre de mai Nouvelles du verger");
  await options.vue.findByTitle("Contenu du message");
  expect(
    within(options.vue.getByRole("article")).getByText("bureau@recette.test"),
  ).toBeTruthy();
  expect(options.vue.container.querySelector("time")?.dateTime).toBe(
    new Date(atelier.messages[0].date * 1000).toISOString(),
  );
  return { ...options, confirmer, source };
}

it("n’ouvre la rédaction que pour la lettre dont l’acceptation en Réception vient de réussir", async () => {
  const { cliquer, source, confirmer, repondre, revenir, vue } =
    await preview();
  await cliquer("Répondre");
  expect(JSON.parse(source.mock.calls[2][1].body)).toMatchObject({
    destination: "reception",
    decision: "accepte",
  });
  expect(repondre).not.toHaveBeenCalled();
  expect(vue.queryByRole("alert")).toBeNull();
  expect(vue.queryByText("Tout vider…")).toBeNull();
  confirmer(decision(atelier.adresse));
  await waitFor(() => expect(repondre).toHaveBeenCalledWith("1-1-20"));
  expect(revenir).not.toHaveBeenCalled();
});

it("n’ouvre pas la rédaction après un conflit ou après avoir quitté le tri", async () => {
  const a = await preview();
  await a.cliquer("Répondre");
  a.confirmer(
    Response.json(
      { compte: 3, revision_compte: 9, decision: acceptee },
      { status: 409 },
    ),
  );
  await a.vue.findByRole("alert");
  expect(a.repondre).not.toHaveBeenCalled();
  a.vue.unmount();
  const b = await preview();
  await b.cliquer("Répondre");
  b.vue.unmount();
  b.confirmer(decision(atelier.adresse));
  await waitFor(() => expect(b.tri.intentions()).toHaveLength(0));
  expect(b.repondre).not.toHaveBeenCalled();
});

it.each([
  { etat: "refuse", destination: "reception" },
  { etat: "accepte", destination: "flux" },
])(
  "n’ouvre rien si la décision confirmée diffère de la demande ($etat, $destination)",
  async (choix) => {
    const { cliquer, confirmer, repondre, vue } = await preview();
    await cliquer("Répondre");
    confirmer(
      Response.json({
        compte: 3,
        revision_compte: 9,
        decision: { ...acceptee, ...choix },
      }),
    );
    await vue.findByRole("alert");
    expect(repondre).not.toHaveBeenCalled();
  },
);

it("attend le marquage de la lettre dépliée avant le retour, sans ouvrir de brouillon", async () => {
  const { cliquer, source, confirmer, repondre, revenir } = await preview();
  let valider!: (r: Response) => void;
  source.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      valider = resolve;
    }),
  );
  await cliquer("Marquer comme lu");
  expect(source).toHaveBeenCalledTimes(3);
  confirmer(decision(atelier.adresse));
  await waitFor(() =>
    expect(source.mock.lastCall?.[0]).toBe("/api/v1/messages/1-1-20/open"),
  );
  expect(revenir).not.toHaveBeenCalled();
  valider(Response.json({ fil: "Lettre de mai", revision: 10 }));
  await waitFor(() => expect(revenir).toHaveBeenCalledTimes(1));
  expect(repondre).not.toHaveBeenCalled();
});

it("signale un échec du marquage après l’admission", async () => {
  const { cliquer, source, confirmer, vue, revenir } = await preview();
  source.mockRejectedValueOnce(new Error());
  await cliquer("Marquer comme lu");
  confirmer(decision(atelier.adresse));
  expect((await vue.findByRole("alert")).textContent).toContain(
    "L’expéditeur est accepté",
  );
  expect(revenir).not.toHaveBeenCalled();
});
