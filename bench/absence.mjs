// Le répondeur est local et reste modifiable sans autorisation du fournisseur.
import { base, ouvrirAbsence, ouvrirNavigateur } from "./absence-commune.mjs";

const MESSAGE = "Je suis absent jusqu’au 8 janvier.";
// En janvier, New York vit cinq heures derrière UTC.
const DEBUT = Date.UTC(2027, 0, 4, 14) / 1000;
const FIN = Date.UTC(2027, 0, 8, 23) / 1000;

const navigateur = await ouvrirNavigateur();
try {
  const { reponse, page } = await ouvrirAbsence(navigateur, false);
  const etat = async () =>
    (await (await page.request.get(new URL("/api/v1/auto-reply", base).href)).json()).reponse;
  await reponse.getByRole("button", { name: "Modifier la réponse" }).click();
  await reponse.getByText("Période, facultative").click();
  await reponse.getByLabel("Message envoyé en réponse").fill(MESSAGE);
  await reponse.getByLabel("Fuseau horaire").selectOption("America/New_York");
  const borne = async (nom, date, heure) => {
    const groupe = reponse.getByRole("group", { name: nom, exact: true });
    await groupe.getByLabel("Date", { exact: true }).fill(date);
    await groupe.getByLabel("Heure", { exact: true }).fill(heure);
  };
  await borne("Début", "2027-01-04", "09:00");
  await borne("Fin", "2027-01-08", "18:00");
  await reponse.getByRole("button", { name: "Enregistrer la réponse" }).click();
  await reponse.getByText(MESSAGE).waitFor();
  await reponse.getByRole("switch").click();
  await reponse.getByRole("switch", { checked: true }).waitFor();
  const garde = await etat();
  const instants = Number(garde.debut === DEBUT && garde.fin === FIN);
  const texte = await reponse.textContent();
  const relue = Number(
    garde.active && !garde.nouveaux && garde.message === MESSAGE && texte.includes(MESSAGE),
  );
  const fuseau = Number(
    texte.includes("Du 4 janvier 2027 à 09:00 au 8 janvier 2027 à 18:00") &&
      texte.includes("(heure de America/New_York)"),
  );

  await reponse.getByRole("switch").click();
  await reponse.getByRole("switch", { checked: false }).waitFor();
  const apres = await etat();
  const arretee = Number(!apres.active && apres.message === MESSAGE);
  console.log(JSON.stringify({ relue, instants, fuseau, arretee }));
} finally {
  await navigateur.close();
}
