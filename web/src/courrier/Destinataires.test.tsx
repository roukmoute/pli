import { fireEvent, render, within } from "@solidjs/testing-library";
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
