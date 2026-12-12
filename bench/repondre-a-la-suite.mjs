// Répondre au premier fil de la pile, ignorer le deuxième, quitter le troisième en
// brouillon, au clavier, puis reprendre la série. La sonde rend ses observations en JSON.
import assert from "node:assert/strict";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";
import {
  api,
  attendre,
  banc,
  empiler,
  ouvrirSerie,
  serie,
  suivreEnvois,
} from "./suite.mjs";

const base = process.argv[2];
const { adresse, lettres } = banc("preparer", "lea", "noa", "bob");
const PREMIERE = "Réponse au premier fil.";
const TROISIEME = "Réponse au troisième fil, à finir.";

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({
    viewport: { width: 1280, height: 900 },
  });
  page.setDefaultTimeout(12000);
  await connecter(page, base, adresse, adresse);
  const serveur = api(page);
  const pile = await empiler(page);
  const envois = suivreEnvois(page);
  await ouvrirSerie(page);
  const mode = serie(page);

  // À chaque fil, la position s’annonce et le corps de la réponse prend le focus.
  let annonces = 0;
  let focus = 0;
  const ordre = [];
  async function arriver(position) {
    await mode.position
      .filter({ hasText: new RegExp(`^${position}$`) })
      .waitFor();
    annonces++;
    ordre.push(await mode.objet());
    await mode.reponse.getByText(/^Réponse à /).waitFor();
    await page.waitForFunction(
      () =>
        document.activeElement?.isContentEditable &&
        document.activeElement.closest("article") !== null,
    );
    focus++;
  }
  // Tab mène du corps aux commandes du fil : Envoyer, Ignorer, puis Quitter.
  async function commander(nom, tabulations) {
    for (let i = 0; i < tabulations; i++) await page.keyboard.press("Tab");
    await page.waitForFunction(
      (attendu) => document.activeElement?.textContent?.trim() === attendu,
      nom,
    );
    await page.keyboard.press("Enter");
  }

  await arriver("1 sur 3");
  await page.keyboard.type(PREMIERE);
  await commander("Envoyer et passer au suivant", 1);
  await arriver("2 sur 3");
  await commander("Ignorer", 2);
  await arriver("3 sur 3");
  await page.keyboard.type(TROISIEME);
  await commander("Quitter", 3);
  await page
    .getByRole("heading", { name: "Répondre plus tard", level: 1 })
    .waitFor();

  // La réponse acceptée, classée dans Envoyés, sort son fil de la pile, et lui seul.
  assert.equal(envois.length, 1);
  await attendre(
    () => serveur.etat(envois[0]),
    (etat) => etat === "classe",
  );
  const idDe = (objet) => pile.find((f) => f.objet === objet).id;
  const restantsIds = (
    await attendre(
      () => serveur.fils("repondre_plus_tard"),
      (liste) => liste.length < 3,
    )
  ).map((f) => f.id);
  const restants = restantsIds.length;
  const sortis = Number(
    !restantsIds.includes(idDe(ordre[0])) &&
      [ordre[1], ordre[2]].every((o) => restantsIds.includes(idDe(o))),
  );

  // Reprise : le deuxième fil se présente de nouveau, puis le troisième avec son brouillon.
  await page.getByRole("link", { name: "Répondre à la suite" }).click();
  await mode.position.filter({ hasText: /^1 sur 2$/ }).waitFor();
  assert.equal(await mode.objet(), ordre[1]);
  await mode.reponse.getByText(/^Réponse à /).waitFor();
  await mode.commande("Ignorer").click();
  await mode.position.filter({ hasText: /^2 sur 2$/ }).waitFor();
  const troisieme = lettres[ordre[2]].correspondant;
  const nom = troisieme[0].toUpperCase() + troisieme.slice(1).split("-")[0];
  const corps = mode.reponse.getByRole("textbox", {
    name: "Contenu du message",
  });
  await corps.waitFor();
  const repris = Number(
    (await mode.objet()) === ordre[2] &&
      (await corps.textContent()).includes(TROISIEME) &&
      (await mode.reponse.getByText(`Réponse à ${nom}`).count()) === 1,
  );
  await mode.commande("Quitter").click();
  await page
    .getByRole("heading", { name: "Répondre plus tard", level: 1 })
    .waitFor();

  // Il ne reste que le brouillon du troisième fil, adressé à son correspondant. Une
  // réponse ignorée quitte la messagerie, puis la base : la liste se relit jusque-là.
  const resumes = await attendre(
    async () => (await serveur.lire("/drafts")).brouillons,
    (liste) => liste.length <= 1,
    15000,
  ).catch(async () => (await serveur.lire("/drafts")).brouillons);
  const gardes = await Promise.all(
    resumes.map((r) => serveur.lire(`/drafts/${r.id}`)),
  );
  assert.ok(
    gardes.every(
      (b) =>
        b.origine?.fil === idDe(ordre[2]) &&
        b.destinataires.to.map((d) => d.address).join() === troisieme &&
        b.texte.includes(TROISIEME),
    ),
    JSON.stringify(gardes),
  );
  const brouillons = gardes.length;

  // Chaque correspondant ne reçoit que la réponse à sa propre lettre.
  let recus = 0;
  let melanges = 0;
  for (const [objet, { correspondant, message_id }] of Object.entries(
    lettres,
  )) {
    for (const lettre of banc("recus", correspondant)) {
      recus++;
      const sienne =
        objet === ordre[0] &&
        lettre.objet === `Re: ${objet}` &&
        lettre.en_reponse_a === message_id &&
        lettre.texte.startsWith(PREMIERE);
      if (!sienne) melanges++;
    }
  }

  console.log(
    JSON.stringify({
      annonces,
      focus,
      restants,
      sortis,
      repris,
      brouillons,
      recus,
      melanges,
    }),
  );
} finally {
  await navigateur.close();
}
