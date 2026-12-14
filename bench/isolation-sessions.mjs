// Sonde d’acceptation : une lettre pour le second compte ne produit rien dans le flux
// d’événements du premier, la session du premier ne bascule pas sur la boîte du second, et
// la déconnexion du second invalide son cookie côté serveur sans toucher au premier.
import { appels, attendre, banc, deuxComptes } from "./isolation-commune.mjs";

const base = process.argv[2];
await deuxComptes(base, async (a, b, { second }) => {
  const premier = appels(a.page, base);
  // La lettre d’un nouvel expéditeur attend sa décision : le second compte la voit arriver.
  const decision = async (adresse) =>
    (await b.page.request.get(premier.url(`/screener/decisions?${new URLSearchParams({ adresse })}`))).json();

  // Chaque compte écoute son propre flux ; ce qui arrive avant la lettre ne compte pas.
  const ecouter = (compte) =>
    compte.page.evaluate((adresse) => {
      window.evenements = [];
      new EventSource(adresse).addEventListener("revision", (e) => window.evenements.push(e.data));
    }, premier.url(`/events?compte=${compte.id}`));
  const recus = (compte) => compte.page.evaluate(() => window.evenements.length);
  await ecouter(a);
  await ecouter(b);
  await a.page.waitForTimeout(2000);
  const [dejaA, dejaB] = [await recus(a), await recus(b)];
  const expediteur = banc("livrer", second.adresse, `Avis ${b.mot}`);
  await attendre(() => decision(expediteur), (d) => d.etat === "en_attente");
  await a.page.waitForTimeout(2000);
  const notifications = (await recus(a)) - dejaA;
  // Le témoin : le flux du second compte, lui, annonce sa lettre.
  const annonce = Number((await recus(b)) > dejaB);

  const bascule = await a.page.request.put(premier.url(`/accounts/${b.id}/active`), {
    failOnStatusCode: false,
  });

  // Le cookie du second, gardé avant sa déconnexion, ne rouvre plus rien.
  const cookie = (await b.page.context().cookies())
    .map((c) => `${c.name}=${c.value}`)
    .join("; ");
  const sortie = await b.page.request.delete(premier.url("/session"));
  const ancien = await fetch(premier.url("/session"), { headers: { cookie } });
  const maintien = await a.page.request.get(premier.url("/session"));
  return {
    notifications,
    annonce,
    bascule: bascule.status(),
    sortie: sortie.status(),
    deconnexion: ancien.status,
    maintien: maintien.status(),
  };
});
