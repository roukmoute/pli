// Sonde d’acceptation de la carte « Rédiger à partir d’un modèle » : un modèle enregistré
// depuis la rédaction s’insère dans deux brouillons. Modifier ensuite le premier brouillon
// ne change ni le second ni le modèle, et modifier le modèle ne change aucun brouillon.
import { setTimeout as pause } from "node:timers/promises";
import { connecter, decrire, observerChargement, ouvrirNavigateur } from "./navigateur.mjs";
import { banc, gestes } from "./redaction-commune.mjs";

const base = process.argv[2];
const boite = banc("boite");
const correspondant = banc("boite");
const OBJET = "Relance du devis";
const TEXTE = "Où en est le devis de l’atelier ?";
const api = (route) => new URL(`/api/v1${route}`, base).href;

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  await connecter(page, base, boite, boite);
  const chargement = observerChargement(page);
  const { bouton, corps, ecrire, saisir } = gestes(page, boite);
  const lire = async (route) => (await page.request.get(api(route))).json();

  // Le modèle naît d’un brouillon : son objet propose le nom du modèle.
  await ecrire(correspondant, OBJET);
  await saisir(TEXTE);
  await bouton("Plus d’options").click();
  await bouton("Enregistrer comme modèle").click();
  const enregistrement = page.getByRole("dialog", { name: "Enregistrer comme modèle" });
  await enregistrement.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await page.getByText(`Modèle enregistré : ${OBJET}`, { exact: true }).waitFor();
  const [modele] = (await lire("/templates")).modeles;
  // « Écrire » garde le nouveau message en cours tant qu’il n’a pas d’adresse : on
  // l’enregistre pour que chaque brouillon suivant parte d’une rédaction vide.
  await bouton("Enregistrer").click();
  await page.waitForURL(/\/ecrire\/[0-9a-f-]{36}$/);

  /** Un nouveau brouillon, sans objet, qui reçoit le modèle puis s’enregistre. */
  async function brouillonDuModele() {
    await ecrire(correspondant, "");
    await bouton("Plus d’options").click();
    await bouton("Insérer un modèle").click();
    const choix = page.getByRole("dialog", { name: "Insérer un modèle" });
    await choix.getByRole("button", { name: OBJET, exact: true }).click();
    await decrire(
      chargement,
      page.getByText(`Modèle inséré : ${OBJET}`, { exact: true }).waitFor(),
    );
    await bouton("Enregistrer").click();
    await page.waitForURL(/\/ecrire\/[0-9a-f-]{36}$/);
    const id = page.url().split("/").pop();
    for (let fin = Date.now() + 15000; ; ) {
      const brouillon = await lire(`/drafts/${id}`);
      if (brouillon.texte?.includes(TEXTE)) return { id, brouillon };
      if (Date.now() > fin) throw new Error("Le brouillon n’a pas reçu le modèle.");
      await pause(100);
    }
  }
  const premier = await brouillonDuModele();
  const second = await brouillonDuModele();
  const recu = (b) => b.objet === OBJET && b.texte.includes(TEXTE);
  const inseres = Number(recu(premier.brouillon) && recu(second.brouillon) && premier.id !== second.id);

  // Le premier brouillon change : ni le second ni le modèle ne le suivent.
  await page.goto(new URL(`/ecrire/${premier.id}`, base).href);
  await corps.waitFor();
  await corps.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" Merci d’avance.");
  await bouton("Enregistrer").click();
  for (let fin = Date.now() + 15000; ; ) {
    if ((await lire(`/drafts/${premier.id}`)).texte.includes("Merci d’avance.")) break;
    if (Date.now() > fin) throw new Error("Le premier brouillon n’a pas été enregistré.");
    await pause(100);
  }
  const secondApres = await lire(`/drafts/${second.id}`);
  const modeleApres = (await lire("/templates")).modeles[0];
  const garde = (b) => b.texte === second.brouillon.texte && b.objet === OBJET;
  const deuxieme = Number(garde(secondApres) && !secondApres.texte.includes("Merci d’avance."));
  const intact = Number(modeleApres.texte === modele.texte && !modeleApres.texte.includes("Merci d’avance."));

  // Le modèle change à son tour : les brouillons déjà créés gardent leur contenu.
  const revise = await page.request.put(api(`/templates/${modele.id}`), {
    data: { nom: OBJET, objet: "Autre objet", texte: "Texte révisé.", html: "<p>Texte révisé.</p>" },
  });
  if (revise.status() !== 200) throw new Error(await revise.text());
  const apres = await Promise.all([premier, second].map((b) => lire(`/drafts/${b.id}`)));
  const brouillons = Number(
    apres.every((b) => b.objet === OBJET && b.texte.includes(TEXTE) && !b.texte.includes("Texte révisé")),
  );
  console.log(JSON.stringify({ inseres, second: deuxieme, modele: intact, brouillons }));
} finally {
  await navigateur.close();
}
