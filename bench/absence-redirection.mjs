// Sonde d’acceptation de la carte « Régler l’absence et la redirection » : le courrier reçu
// part vers deux adresses, sans copie gardée dans la boîte. L’écran montre les adresses et
// le sort de la copie relus chez l’hébergeur, qui redirige bien ainsi.
import { randomUUID } from "node:crypto";
import { chezHebergeur, ouvrirAbsence, ouvrirNavigateur } from "./absence-commune.mjs";

const jeton = randomUUID().slice(0, 8);
const CIBLES = [`bob.${jeton}@exemple.test`, `carole.${jeton}@exemple.test`];

const navigateur = await ouvrirNavigateur();
try {
  const { redirection } = await ouvrirAbsence(navigateur);
  await redirection
    .getByText("Le courrier reçu n’est redirigé vers aucune adresse.")
    .waitFor();
  await redirection
    .getByLabel("Adresses de destination, séparées par des virgules")
    .fill(CIBLES.join(", "));
  await redirection.getByLabel("Garder une copie dans cette boîte").uncheck();
  await redirection.getByRole("button", { name: "Rediriger", exact: true }).click();
  await redirection.getByText("Le courrier reçu part aussi vers :").waitFor();

  const affichees = await redirection.getByRole("listitem").allTextContents();
  const cibles = affichees.filter((adresse) => CIBLES.includes(adresse)).length;
  const copie = Number(
    (await redirection.textContent()).includes(
      "Aucune copie ne reste dans cette boîte : le courrier transféré en est effacé.",
    ),
  );
  const hote = await chezHebergeur("/forwarding_addresses");
  const adresses = hote.redirect_adresses.map((cible) => cible.email);
  const hebergeur = Number(
    hote.is_enabled === true &&
      hote.has_dont_deliver === true &&
      JSON.stringify(adresses) === JSON.stringify(CIBLES),
  );
  console.log(JSON.stringify({ cibles, copie, hebergeur }));
} finally {
  await navigateur.close();
}
