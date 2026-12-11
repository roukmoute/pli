import { fireEvent, render, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { expect, it, vi } from "vitest";
import type { Destinataires } from "../sync/brouillons-api";
import { ChampDestinataires } from "./Destinataires";

const zoe = { address: "zoe@exemple.test", name: "Zoé Müller" };
const bob = { address: "bob@exemple.test", name: null };
const VIDE: Destinataires = { to: [], cc: [], bcc: [] };

// Deux champs d’une même lettre, et le journal de ses changements.
function ouvrir(initial: Destinataires = VIDE) {
  const changements = vi.fn();
  const view = render(() => {
    const [destinataires, garder] = createSignal(initial);
    const changer = (suivants: Destinataires) => {
      changements(suivants);
      garder(suivants);
    };
    return (
      <>
        <ChampDestinataires
          champ="to"
          premier
          destinataires={destinataires()}
          changer={changer}
        />
        <ChampDestinataires
          champ="cc"
          destinataires={destinataires()}
          changer={changer}
        />
      </>
    );
  });
  const champ = (nom: string) => view.getByLabelText(nom) as HTMLInputElement;
  const etiquettes = (nom: string) =>
    within(view.getByRole("list", { name: `Destinataires ${nom}` }))
      .queryAllByRole("listitem")
      .map((ligne) => ligne.textContent);
  const saisir = (nom: string, texte: string, touche = "Enter") => {
    champ(nom).value = texte;
    return fireEvent.keyDown(champ(nom), { key: touche });
  };
  const annonces = () =>
    view.getAllByRole("status").map((annonce) => annonce.textContent);
  return { view, changements, champ, etiquettes, saisir, annonces };
}

it("place le focus sur le premier champ et valide une adresse saisie", async () => {
  const { view, changements, champ, etiquettes, saisir } = ouvrir();
  await view.findByLabelText("À");
  expect(document.activeElement).toBe(champ("À"));
  // Entrée, la virgule et le point-virgule valident sans s’inscrire dans le champ.
  for (const [texte, touche] of [
    ["zoe@exemple.test", "Enter"],
    ["bob@exemple.test", ","],
    ["lea@exemple.test", ";"],
  ]) {
    expect(saisir("À", texte, touche)).toBe(false);
    expect(champ("À").value).toBe("");
    await view.findByRole("button", { name: `Corriger ${texte}` });
  }
  expect(etiquettes("À")).toEqual([
    "zoe@exemple.test×",
    "bob@exemple.test×",
    "lea@exemple.test×",
  ]);
  expect(etiquettes("Cc")).toEqual([]);
  expect(changements).toHaveBeenCalledTimes(3);
  // Une autre touche laisse la saisie en cours.
  expect(saisir("À", "carla@exemple.test", "a")).toBe(true);
  expect(champ("À").value).toBe("carla@exemple.test");
  // Quitter le champ valide ce qui s’y trouve. Vide, il ne change rien.
  fireEvent.blur(champ("À"));
  await view.findByRole("button", { name: "Corriger carla@exemple.test" });
  expect(changements).toHaveBeenCalledTimes(4);
  fireEvent.blur(champ("À"));
  saisir("À", " , ;");
  expect(changements).toHaveBeenCalledTimes(4);
  expect(champ("À").value).toBe("");
});

it("crée un destinataire par adresse collée, noms accentués compris", async () => {
  const { view, changements, champ, etiquettes } = ouvrir();
  const coller = (texte: string) =>
    fireEvent.paste(champ("À"), { clipboardData: { getData: () => texte } });
  expect(coller('"Zoé Müller" <zoe@exemple.test>, bob@exemple.test')).toBe(
    false,
  );
  const etiquette = await view.findByRole("button", {
    name: "Corriger zoe@exemple.test",
  });
  expect(etiquette.textContent).toBe("Zoé Müller");
  expect(etiquette.title).toBe('"Zoé Müller" <zoe@exemple.test>');
  expect(etiquettes("À")).toEqual(["Zoé Müller×", "bob@exemple.test×"]);
  expect(changements).toHaveBeenCalledTimes(1);
  expect(changements).toHaveBeenLastCalledWith({
    to: [zoe, bob],
    cc: [],
    bcc: [],
  });
  // Le collage complète ce qui est déjà saisi.
  champ("À").value = "car";
  expect(coller("la@exemple.test")).toBe(false);
  await view.findByRole("button", { name: "Corriger carla@exemple.test" });
  expect(champ("À").value).toBe("");
  // Sans adresse, le collage reste une saisie ordinaire.
  champ("À").value = "le";
  expect(coller("a")).toBe(true);
  expect(fireEvent.paste(champ("À"))).toBe(true);
  expect(champ("À").value).toBe("le");
  expect(changements).toHaveBeenCalledTimes(2);
});

it("signale une adresse à corriger et la corrige sur place", async () => {
  const { view, changements, champ, etiquettes, saisir } = ouvrir({
    ...VIDE,
    to: [zoe],
  });
  saisir("À", "bob@");
  const invalide = await view.findByRole("button", { name: "Corriger bob@" });
  saisir("À", "lea@exemple.test");
  await view.findByRole("button", { name: "Corriger lea@exemple.test" });
  expect(invalide.textContent).toBe("bob@à corriger");
  expect(invalide.parentElement?.hasAttribute("data-invalide")).toBe(true);
  const valide = view.getByRole("button", {
    name: "Corriger zoe@exemple.test",
  });
  expect(valide.parentElement?.hasAttribute("data-invalide")).toBe(false);
  expect(etiquettes("À")).toEqual([
    "Zoé Müller×",
    "bob@à corriger×",
    "lea@exemple.test×",
  ]);
  changements.mockClear();

  fireEvent.click(invalide);
  const correction = (await view.findByRole("textbox", {
    name: "Corriger bob@",
  })) as HTMLInputElement;
  expect(correction.value).toBe("bob@");
  expect(document.activeElement).toBe(correction);
  // Une touche ordinaire laisse la correction ouverte.
  expect(fireEvent.keyDown(correction, { key: "a" })).toBe(true);
  expect(view.queryByRole("textbox", { name: "Corriger bob@" })).toBe(
    correction,
  );
  correction.value = "bob@exemple.test";
  expect(fireEvent.keyDown(correction, { key: "Enter" })).toBe(false);
  await view.findByRole("button", { name: "Corriger bob@exemple.test" });
  // L’étiquette corrigée garde sa place, et la saisie reprend dans le champ.
  expect(etiquettes("À")).toEqual([
    "Zoé Müller×",
    "bob@exemple.test×",
    "lea@exemple.test×",
  ]);
  expect(document.activeElement).toBe(champ("À"));
  // La perte de focus qui suit la validation ne la rejoue pas.
  fireEvent.blur(correction);
  expect(changements).toHaveBeenCalledTimes(1);
});

it("renonce à une correction ou la valide en quittant le champ", async () => {
  const { view, changements, champ, etiquettes } = ouvrir({
    ...VIDE,
    to: [zoe, bob],
  });
  const corriger = async (adresse: string) => {
    fireEvent.click(view.getByRole("button", { name: `Corriger ${adresse}` }));
    return (await view.findByRole("textbox", {
      name: `Corriger ${adresse}`,
    })) as HTMLInputElement;
  };
  // Échap renonce, même après une saisie.
  let correction = await corriger("bob@exemple.test");
  correction.value = "autre@exemple.test";
  expect(fireEvent.keyDown(correction, { key: "Escape" })).toBe(false);
  await view.findByRole("button", { name: "Corriger bob@exemple.test" });
  expect(document.activeElement).toBe(champ("À"));
  // Valider sans rien changer ne modifie pas la lettre.
  correction = await corriger("zoe@exemple.test");
  expect(correction.value).toBe('"Zoé Müller" <zoe@exemple.test>');
  fireEvent.keyDown(correction, { key: "Enter" });
  await view.findByRole("button", { name: "Corriger zoe@exemple.test" });
  expect(changements).not.toHaveBeenCalled();

  // Quitter le champ valide : deux adresses prennent la place d’une seule.
  correction = await corriger("zoe@exemple.test");
  correction.value = "Zoé <zoe@exemple.org>; lea@exemple.test";
  fireEvent.blur(correction);
  await view.findByRole("button", { name: "Corriger lea@exemple.test" });
  expect(etiquettes("À")).toEqual([
    "Zoé×",
    "lea@exemple.test×",
    "bob@exemple.test×",
  ]);
  // Une correction vidée retire l’étiquette.
  correction = await corriger("lea@exemple.test");
  correction.value = " ";
  fireEvent.keyDown(correction, { key: "Enter" });
  await view.findByRole("button", { name: "Corriger zoe@exemple.org" });
  expect(etiquettes("À")).toEqual(["Zoé×", "bob@exemple.test×"]);
  expect(changements).toHaveBeenCalledTimes(2);
});

it("signale un destinataire déjà présent sans l’ajouter, puis retire une étiquette", async () => {
  const { view, changements, champ, etiquettes, saisir, annonces } = ouvrir({
    ...VIDE,
    to: [zoe, bob],
  });
  expect(annonces()).toEqual(["", ""]);
  saisir("Cc", "ZOE@exemple.test, lea@exemple.test, Bob <bob@exemple.test>");
  await view.findByRole("button", { name: "Corriger lea@exemple.test" });
  expect(etiquettes("Cc")).toEqual(["lea@exemple.test×"]);
  expect(annonces()).toEqual([
    "",
    "Déjà parmi les destinataires : ZOE@exemple.test, bob@exemple.test",
  ]);
  // L’ajout suivant efface le signalement.
  saisir("Cc", "carla@exemple.test");
  await view.findByRole("button", { name: "Corriger carla@exemple.test" });
  expect(annonces()).toEqual(["", ""]);

  saisir("À", "bob@exemple.test");
  await view.findByText("Déjà parmi les destinataires : bob@exemple.test");
  changements.mockClear();
  fireEvent.click(
    view.getByRole("button", { name: "Retirer zoe@exemple.test" }),
  );
  await view.findByRole("button", { name: "Corriger bob@exemple.test" });
  expect(etiquettes("À")).toEqual(["bob@exemple.test×"]);
  expect(etiquettes("Cc")).toEqual([
    "lea@exemple.test×",
    "carla@exemple.test×",
  ]);
  expect(annonces()).toEqual(["", ""]);
  expect(document.activeElement).toBe(champ("À"));
  expect(changements).toHaveBeenCalledTimes(1);
});

const LEA = { adresse: "lea@recette.test", nom: "Léa Rivière", envois: 3 };
const LEON = { adresse: "leon@recette.test", nom: null, envois: 1 };
const ZOE = { adresse: "zoe@recette.test", nom: "Zoé", envois: 1 };

// Le serveur garde chaque demande de suggestions ; chacune attend sa réponse.
function serveur() {
  const demandes: {
    q: string | null;
    signal: AbortSignal;
    repondre: (reponse: Response) => void;
  }[] = [];
  vi.stubGlobal(
    "fetch",
    (adresse: string, init: RequestInit) =>
      new Promise<Response>((repondre) => {
        const url = new URL(adresse, "http://pli.test");
        expect(url.pathname).toBe("/api/v1/recipients/suggest");
        demandes.push({
          q: url.searchParams.get("q"),
          signal: init.signal as AbortSignal,
          repondre,
        });
      }),
  );
  const proposer = (rang: number, ...suggestions: unknown[]) =>
    demandes[rang].repondre(
      Response.json({ requete: demandes[rang].q, suggestions }),
    );
  return { demandes, proposer };
}

function taper(champ: HTMLInputElement, texte: string) {
  champ.value = texte;
  fireEvent.input(champ);
}

const options = (liste: HTMLElement) =>
  within(liste)
    .getAllByRole("option")
    .map((option) => [
      option.textContent,
      option.getAttribute("aria-selected"),
    ]);

it("propose les destinataires déjà écrits et en reprend un au clavier", async () => {
  const { demandes, proposer } = serveur();
  const { view, changements, champ, etiquettes } = ouvrir();
  const a = champ("À");
  expect(a.getAttribute("role")).toBe("combobox");
  expect(a.getAttribute("aria-autocomplete")).toBe("list");
  expect(a.getAttribute("aria-expanded")).toBe("false");
  // Sans liste, les flèches gardent leur effet habituel.
  expect(fireEvent.keyDown(a, { key: "ArrowDown" })).toBe(true);
  taper(a, " lé ");
  expect(demandes.map((d) => d.q)).toEqual(["lé"]);
  proposer(0, LEA, LEON, ZOE);
  const liste = await view.findByRole("listbox", { name: "Suggestions À" });
  expect(a.getAttribute("aria-controls")).toBe(liste.id);
  expect(a.getAttribute("aria-expanded")).toBe("true");
  expect(a.hasAttribute("aria-activedescendant")).toBe(false);
  expect(options(liste)).toEqual([
    ["Léa Rivièrelea@recette.test", "false"],
    ["leon@recette.test", "false"],
    ["Zoézoe@recette.test", "false"],
  ]);
  const [premiere, seconde, derniere] = within(liste).getAllByRole("option");
  // La flèche vers le haut part de la dernière suggestion ; la liste boucle.
  for (const [touche, surlignee] of [
    ["ArrowUp", derniere],
    ["ArrowDown", premiere],
    ["ArrowDown", seconde],
    ["ArrowUp", premiere],
    ["ArrowUp", derniere],
    ["ArrowUp", seconde],
  ] as const) {
    expect(fireEvent.keyDown(a, { key: touche })).toBe(false);
    await waitFor(() =>
      expect(a.getAttribute("aria-activedescendant")).toBe(surlignee.id),
    );
    expect(surlignee.getAttribute("aria-selected")).toBe("true");
  }
  expect(premiere.getAttribute("aria-selected")).toBe("false");
  expect(derniere.getAttribute("aria-selected")).toBe("false");
  // Entrée reprend la suggestion surlignée et ferme la liste.
  expect(fireEvent.keyDown(a, { key: "Enter" })).toBe(false);
  await view.findByRole("button", { name: "Corriger leon@recette.test" });
  expect(etiquettes("À")).toEqual(["leon@recette.test×"]);
  expect(changements).toHaveBeenLastCalledWith({
    ...VIDE,
    to: [{ address: "leon@recette.test", name: null }],
  });
  expect(a.value).toBe("");
  expect(view.queryByRole("listbox")).toBeNull();
  expect(a.getAttribute("aria-expanded")).toBe("false");
  expect(a.hasAttribute("aria-activedescendant")).toBe(false);
  expect(document.activeElement).toBe(a);
});

it("reprend une suggestion d’un clic, sans proposer une adresse de la lettre", async () => {
  const { proposer } = serveur();
  const { view, changements, champ, etiquettes } = ouvrir({
    ...VIDE,
    to: [{ address: "LEON@recette.test", name: null }],
  });
  const cc = champ("Cc");
  cc.focus();
  taper(cc, "le");
  proposer(0, LEA, LEON);
  const liste = await view.findByRole("listbox", { name: "Suggestions Cc" });
  expect(options(liste)).toEqual([["Léa Rivièrelea@recette.test", "false"]]);
  const lea = within(liste).getByRole("option");
  // Appuyer sur la suggestion laisse le focus au champ, sans valider la saisie.
  expect(fireEvent.mouseDown(lea)).toBe(false);
  fireEvent.click(lea);
  await view.findByRole("button", { name: "Corriger lea@recette.test" });
  expect(etiquettes("Cc")).toEqual(["Léa Rivière×"]);
  expect(changements).toHaveBeenCalledTimes(1);
  expect(changements).toHaveBeenLastCalledWith({
    ...VIDE,
    to: [{ address: "LEON@recette.test", name: null }],
    cc: [{ address: "lea@recette.test", name: "Léa Rivière" }],
  });
  expect(cc.value).toBe("");
  expect(view.queryByRole("listbox")).toBeNull();
});

it("laisse saisir une adresse inédite et ferme la liste avec Échap", async () => {
  const { demandes, proposer } = serveur();
  const { view, champ, etiquettes, saisir } = ouvrir();
  const a = champ("À");
  taper(a, "le");
  proposer(0, LEA);
  await view.findByRole("listbox", { name: "Suggestions À" });
  expect(fireEvent.keyDown(a, { key: "Escape" })).toBe(false);
  await waitFor(() => expect(view.queryByRole("listbox")).toBeNull());
  expect(a.value).toBe("le");
  // Liste fermée, Échap n’a plus rien à faire.
  expect(fireEvent.keyDown(a, { key: "Escape" })).toBe(true);
  // Sans suggestion surlignée, Entrée valide la saisie telle quelle.
  taper(a, "nina@recette.test");
  proposer(1, LEA);
  await view.findByRole("listbox", { name: "Suggestions À" });
  expect(saisir("À", "nina@recette.test")).toBe(false);
  await view.findByRole("button", { name: "Corriger nina@recette.test" });
  expect(etiquettes("À")).toEqual(["nina@recette.test×"]);
  expect(view.queryByRole("listbox")).toBeNull();
  // Échap abandonne aussi une demande encore en cours.
  taper(a, "zo");
  fireEvent.keyDown(a, { key: "Escape" });
  expect(demandes[2].signal.aborted).toBe(true);
  // Quitter le champ ferme la liste.
  taper(a, "lé");
  proposer(3, LEA);
  await view.findByRole("listbox", { name: "Suggestions À" });
  fireEvent.blur(a);
  await waitFor(() => expect(view.queryByRole("listbox")).toBeNull());
});

it("ne demande rien sans lettre ni chiffre, et oublie une réponse dépassée ou en échec", async () => {
  const { demandes, proposer } = serveur();
  const { view, champ } = ouvrir();
  const a = champ("À");
  taper(a, " @. ");
  taper(a, "");
  expect(demandes).toHaveLength(0);
  // Chaque frappe remplace la demande précédente, dont la réponse ne compte plus.
  taper(a, "l");
  taper(a, "le");
  expect(demandes.map((d) => [d.q, d.signal.aborted])).toEqual([
    ["l", true],
    ["le", false],
  ]);
  proposer(1, LEA);
  const liste = await view.findByRole("listbox", { name: "Suggestions À" });
  proposer(0, LEON);
  await new Promise((fin) => setTimeout(fin, 20));
  expect(options(liste)).toEqual([["Léa Rivièrelea@recette.test", "false"]]);
  // Une saisie sans mot referme la liste.
  taper(a, "le ;");
  taper(a, ";");
  await waitFor(() => expect(view.queryByRole("listbox")).toBeNull());
  // Une demande en échec ne propose rien.
  taper(a, "lea");
  demandes[2].repondre(
    Response.json(
      { code: "indisponible", message: "Indisponible." },
      { status: 503 },
    ),
  );
  await new Promise((fin) => setTimeout(fin, 20));
  expect(view.queryByRole("listbox")).toBeNull();
  // Fermer la rédaction abandonne la demande en cours.
  taper(a, "lu");
  view.unmount();
  expect(demandes[3].signal.aborted).toBe(true);
});
