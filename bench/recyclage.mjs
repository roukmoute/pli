// Sonde d’acceptation de la carte « Recycler le vieux courrier, comme HEY ». Une boîte aux
// lettres datées montre une fois la lettre d’accueil, qui mène au réglage. Un vieux bulletin
// est exclu depuis le menu de son fil, puis le Flux se recycle après 30 jours, une adresse
// après 90 et son domaine après 30. La messagerie reçoit alors dans sa Corbeille les seuls
// fils dont la lettre la plus récente dépasse la plus longue de leurs périodes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as attendre } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const script = fileURLToPath(new URL("./recyclage.py", import.meta.url));
const python = (...args) =>
  execFileSync("python3", ["-B", script, ...args], { encoding: "utf8" }).trim();
const base = process.argv[2];
const adresse = python("--preparer");
const observer = () => JSON.parse(python("--observer", adresse));

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  await connecter(page, base, adresse, adresse);
  const api = (chemin) => new URL(`/api/v1/${chemin}`, base).href;
  const ligne = (objet) => page.locator("main [data-fil]", { hasText: objet });
  const accueil = page.getByRole("link", { name: /Recyclez votre vieux courrier/ });
  const statut = page.locator("main p[role=status]");

  // La lettre d’accueil paraît en tête de la Réception, avant toute lecture.
  await ligne("Atelier de printemps").waitFor();
  const accueils = await page.locator("[data-section=nouveaux]").getByRole("link", {name:/Recyclez votre vieux courrier/}).count();

  // Trois bulletins datés d’un nouvel expéditeur arrivent ; il est accepté dans le Flux.
  python("--bulletins", adresse);
  await page.getByRole("button", { name: /Nouveaux expéditeurs\s+1$/ }).waitFor();
  const decisions = api("screener/decisions");
  const attente = await (
    await page.request.get(`${decisions}?adresse=bulletin%40flux.test`)
  ).json();
  const acceptation = await page.request.post(decisions, {
    data: {
      adresse: "bulletin@flux.test",
      decision: "accepte",
      destination: "flux",
      revision_attendue: attente.revision,
    },
  });
  assert.equal(acceptation.status(), 200);

  // « Ne pas recycler automatiquement », dans le menu du fil, l’exclut avant tout réglage.
  await page.goto(new URL("/flux", base).href);
  await ligne("Bulletin de septembre").click();
  await page.getByRole("heading", { name: "Bulletin de septembre", level: 1 }).waitFor();
  const plus = page.getByRole("button", { name: "Plus", exact: true });
  const exclure = page.getByRole("button", { name: "Ne pas recycler automatiquement" });
  await plus.click();
  await exclure.click();
  await page.getByText("Ce fil ne sera pas recyclé automatiquement.").waitFor();
  await plus.click();
  await exclure.and(page.locator(":enabled")).waitFor();
  const exclusions = await page
    .getByRole("button", { name: "Ne pas recycler automatiquement", pressed: true })
    .count();
  await page.keyboard.press("Escape");

  // La lettre d’accueil, une fois lue, mène au réglage.
  await page.goto(new URL("/reception", base).href);
  await accueil.waitFor();
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/recycling/presentation")),
    accueil.click(),
  ]);
  await page.getByRole("heading", { name: "Recyclez votre vieux courrier", level: 1 }).waitFor();
  const actions = page.getByRole("article").getByRole("link", { name: "Régler le recyclage" });
  const liens = await actions.count();
  await actions.first().click();
  const titre = page.getByRole("heading", { name: "Centre de recyclage", level: 1 });
  await titre.waitFor();

  // Sans réglage, le Flux d’une boîte neuve se recycle après 90 jours, comme chez HEY.
  const reglageFlux = page.getByLabel("Recycler le Flux après");
  const defaut = Number(await reglageFlux.inputValue());

  // Le Flux se recycle après 30 jours : le vieux bulletin non exclu part aussitôt.
  await reglageFlux.selectOption("30");
  await statut.filter({ hasText: "Réglages du recyclage enregistrés." }).waitFor();
  const aussitot = Number((await statut.innerText()).match(/(\d+) fils? déjà/)?.[1] ?? 0);

  // Une adresse plus patiente que son domaine : la période la plus longue l’emporte.
  for (const [cible, jours] of [
    ["zoe@exemple.test", "90"],
    ["exemple.test", "30"],
  ]) {
    await page.getByLabel("Adresse ou domaine").fill(cible);
    await page.getByLabel("Recycler après").selectOption(jours);
    await page.getByRole("button", { name: "Ajouter" }).click();
    await page.getByRole("combobox", { name: cible, exact: true }).waitFor();
  }
  const regles = await page
    .locator("section[aria-labelledby=recyclage-correspondants] li select")
    .count();

  // La lettre reste parmi les fils déjà vus après un rechargement.
  await page.goto(new URL("/reception", base).href);
  await ligne("Atelier de printemps").waitFor();
  await page.reload();
  await ligne("Atelier de printemps").waitFor();
  const restes = await page.locator("[data-section=deja_vus]").getByRole("link", {name:/Recyclez votre vieux courrier/}).count();

  // La page se rouvre depuis le compte, avec le Flux réglé sur 30 jours.
  await page.locator('header:not(main header) a[href="/compte"]').click();
  await page.getByRole("link", { name: "Recyclage", exact: true }).click();
  // Rechargée, la page se rouvre à son adresse.
  await page.reload();
  const flux = page.getByLabel("Recycler le Flux après");
  await flux.waitFor();
  const comptes = Number((await flux.inputValue()) === "30");

  // Côté serveur, sans navigateur : les fils dépassés gagnent la Corbeille de la
  // messagerie. Le relevé attend deux lettres, puis un état stable.
  await page.close();
  let boite = observer();
  for (let essai = 0; essai < 60 && boite.corbeille.length < 2; essai++) {
    await attendre(500);
    boite = observer();
  }
  for (let precedent = ""; JSON.stringify(boite) !== precedent; ) {
    precedent = JSON.stringify(boite);
    await attendre(1500);
    boite = observer();
  }
  console.log(
    JSON.stringify({
      accueils,
      exclusions,
      liens,
      defaut,
      aussitot,
      regles,
      restes,
      comptes,
      recycles: boite.corbeille.length,
      gardes: boite.reception.length,
    }),
  );
} finally {
  await navigateur.close();
}
