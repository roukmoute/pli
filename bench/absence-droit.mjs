// Le droit des répondeurs du fournisseur ne concerne plus Pli.
import { chezHebergeur, ouvrirAbsence, ouvrirNavigateur, piloter } from "./absence-commune.mjs";

const navigateur = await ouvrirNavigateur();
try {
  const { reponse, redirection, page } = await ouvrirAbsence(navigateur);
  await piloter("droit-repondeurs", false);
  await reponse.getByRole("switch").click();
  const option = reponse.getByLabel(/les nouveaux en attente/);
  await Promise.all([
    page.waitForResponse(
      (r) =>
        r.url().endsWith("/auto-reply") &&
        r.request().method() === "PUT" &&
        r.request().postDataJSON().nouveaux === true &&
        r.ok(),
    ),
    option.check(),
  ]);
  const etat = await (await page.request.get(new URL("/api/v1/auto-reply", page.url()).href)).json();
  const droit = Number(etat.reponse.active && etat.reponse.nouveaux && (await option.isChecked()));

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
