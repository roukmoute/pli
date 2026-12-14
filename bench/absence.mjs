// Sonde d’acceptation de la carte « Régler l’absence et la redirection » : une absence du 4
// au 8 janvier 2027, saisie à l’heure de New York, s’enregistre chez l’hébergeur aux
// instants de ce fuseau ; l’écran montre la réponse relue et écrit sa période dans ce
// fuseau. Arrêtée, elle ne reste active nulle part.
import { attendre, chezHebergeur, ouvrirAbsence, ouvrirNavigateur } from "./absence-commune.mjs";

const MESSAGE = "Je suis absent jusqu’au 8 janvier.";
// En janvier, New York vit cinq heures derrière UTC.
const DEBUT = Date.UTC(2027, 0, 4, 14) / 1000;
const FIN = Date.UTC(2027, 0, 8, 23) / 1000;

const navigateur = await ouvrirNavigateur();
try {
  const { reponse } = await ouvrirAbsence(navigateur);
  await reponse.getByText("Aucune réponse d’absence n’est active.").waitFor();
  await reponse.getByLabel("Message envoyé en réponse").fill(MESSAGE);
  await reponse.getByLabel("Fuseau horaire").selectOption("America/New_York");
  const borne = async (nom, date, heure) => {
    const groupe = reponse.getByRole("group", { name: nom, exact: true });
    await groupe.getByLabel("Date", { exact: true }).fill(date);
    await groupe.getByLabel("Heure", { exact: true }).fill(heure);
  };
  await borne("Début", "2027-01-04", "09:00");
  await borne("Fin", "2027-01-08", "18:00");
  await reponse.getByRole("button", { name: "Activer la réponse" }).click();
  await reponse.getByText("Réponse active :").waitFor();

  const actif = async () =>
    (await chezHebergeur("/auto_reply/model")).find((modele) => modele.is_active);
  const garde = await actif();
  const instants = Number(garde?.started_at === DEBUT && garde?.ended_at === FIN);
  const texte = await reponse.textContent();
  const relue = Number(
    garde?.message === MESSAGE && texte.includes(MESSAGE) && texte.includes(garde.name),
  );
  const fuseau = Number(
    texte.includes("Du 4 janvier 2027 à 09:00 au 8 janvier 2027 à 18:00") &&
      texte.includes("(heure de America/New_York)"),
  );

  await reponse.getByRole("button", { name: "Arrêter la réponse" }).click();
  await reponse.getByText("Aucune réponse d’absence n’est active.").waitFor();
  const arretee = Number(await attendre(async () => !(await actif())));
  console.log(JSON.stringify({ relue, instants, fuseau, arretee }));
} finally {
  await navigateur.close();
}
