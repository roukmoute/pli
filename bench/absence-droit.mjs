// Sonde d’acceptation de la carte « Régler l’absence et la redirection » : l’hébergeur retire
// le droit « Gérer les répondeurs ». Activer une absence est refusé, et la section de la
// réponse nomme ce droit ; la redirection, qui dépend d’un autre droit, se règle quand même.
import {
  chezHebergeur,
  ouvrirAbsence,
  ouvrirNavigateur,
  piloter,
} from "./absence-commune.mjs";

const navigateur = await ouvrirNavigateur();
try {
  const { reponse, redirection } = await ouvrirAbsence(navigateur);
  await reponse.getByText("Aucune réponse d’absence n’est active.").waitFor();
  await piloter("droit-repondeurs", false);
  await reponse.getByLabel("Message envoyé en réponse").fill("Absent cette semaine.");
  await reponse.getByRole("button", { name: "Activer la réponse" }).click();
  const alerte = reponse.getByRole("alert");
  await alerte.waitFor();
  const droit = Number(
    (await alerte.textContent()).includes(
      "le droit « Gérer les répondeurs » manque sur cette adresse",
    ) && (await redirection.getByRole("alert").count()) === 0,
  );

  await redirection
    .getByLabel("Adresses de destination, séparées par des virgules")
    .fill("bob@exemple.test");
  await redirection.getByRole("button", { name: "Rediriger", exact: true }).click();
  await redirection.getByText("Une copie reste dans cette boîte.").waitFor();
  const hote = await chezHebergeur("/forwarding_addresses");
  const relue = Number(
    hote.is_enabled === true &&
      hote.has_dont_deliver === false &&
      hote.redirect_adresses.map((cible) => cible.email).join() === "bob@exemple.test" &&
      (await redirection.textContent()).includes("bob@exemple.test"),
  );
  const modeles = await chezHebergeur("/auto_reply/model");
  const aucune = Number(!modeles.some((modele) => modele.is_active));
  console.log(JSON.stringify({ droit, redirection: relue, aucune }));
} finally {
  await navigateur.close();
}
