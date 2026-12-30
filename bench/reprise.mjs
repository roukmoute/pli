import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { outils } from "./classement-commun.mjs";
import { ouvrirNavigateur, passerVisite } from "./navigateur.mjs";
const base = process.argv[2],
  cwd = fileURLToPath(new URL(".", import.meta.url));
const python = (...args) =>
  execFileSync("python3", ["-B", ...args], { cwd, encoding: "utf8" }).trim();
const adresse = python("brouillons.py", "--preparer");
const livrer = (...objets) =>
  python(
    "-c",
    "import sys; from screener import deliver; deliver(sys.argv[1],sys.argv[2:])",
    adresse,
    ...objets,
  );
const nav = await ouvrirNavigateur();
try {
  const contexte = await nav.newContext();
  await contexte.addInitScript(() => {
    const Source = EventSource;
    window.EventSource = new Proxy(Source, {
      construct(c, args) {
        const source = new c(...args);
        window.couper = () => source.dispatchEvent(new Event("error"));
        return source;
      },
    });
  });
  const statuts = [];
  contexte.on("response", (r) => {
    if (r.url().includes("/api/v1/changes?")) statuts.push(r.status());
  });
  const premier = await contexte.newPage();
  await premier.goto(new URL("/reception", base).href);
  await premier.getByLabel("Adresse de messagerie").fill(adresse);
  await premier.getByLabel("Secret de messagerie").fill(adresse);
  await premier.getByLabel("Appareil de confiance").check();
  await premier.getByRole("button", { name: "Se connecter" }).click();
  await passerVisite(premier);
  const second = await contexte.newPage();
  const onglets = [premier, second];
  await premier.getByRole("button", { name: /Fil A/ }).waitFor();
  await second.goto(new URL("/reception", base).href, {
    waitUntil: "domcontentloaded",
  });
  await second.getByRole("button", { name: /Fil A/ }).waitFor();
  // Le client HTTP reste en ligne pendant la coupure imposée aux deux pages.
  const api = (p) => new URL("/api/v1/" + p, base).href;
  const requetes = premier.request;
  const { lire, attendre } = outils(premier, base);
  livrer("Présentation");
  await premier
    .getByRole("button", { name: /Nouveaux expéditeurs\s+1$/ })
    .waitFor();
  const d = await (
    await requetes.get(api("screener/decisions?adresse=atelier%40recette.test"))
  ).json();
  const acceptation = await requetes.post(api("screener/decisions"), {
    data: {
      adresse: "atelier@recette.test",
      decision: "accepte",
      destination: "reception",
      revision_attendue: d.revision,
    },
  });
  assert.equal(acceptation.status(), 200);
  await Promise.all(
    onglets.map((p) =>
      p.getByRole("button", { name: /Présentation/ }).waitFor(),
    ),
  );
  const ancienne = await (await requetes.get(api("views/reception"))).json();
  await contexte.setOffline(true);
  // Interrompt aussi le socket déjà ouvert, que le pilote Chromium laisse parfois en vie.
  await Promise.all(onglets.map((p) => p.evaluate(() => window.couper?.())));
  await Promise.all(
    onglets.map((p) => p.getByText("Hors ligne", { exact: true }).waitFor()),
  );
  livrer(...Array.from({ length: 9 }, (_, i) => `Reprise courrier ${i + 1}`));
  // Le dépôt SMTP précède l’indexation. Les onglets doivent rester hors ligne
  // jusqu’à ce que le journal qu’ils connaissent ait effectivement expiré.
  await attendre(
    async () => {
      const vue = await lire("views/reception");
      return (
        vue.compteurs.reception === 11 && vue.revision > ancienne.revision + 6
      );
    },
    "Le journal doit tourner pendant la coupure des deux onglets.",
  );
  await contexte.setOffline(false);
  await Promise.all(
    onglets.map((p) =>
      p
        .getByRole("button", { name: /Reprise courrier 9/ })
        .waitFor({ timeout: 15000 }),
    ),
  );
  const photo = await (await requetes.get(api("views/reception"))).json();
  assert.equal(photo.compteurs.reception, 11);
  assert.ok(photo.revision > ancienne.revision + 6);
  await premier.evaluate(({ compte, revision }) => {
    const c = new BroadcastChannel(`pli-evenements-${compte}`);
    c.postMessage({ compte, revision });
    c.postMessage({ compte, revision });
    c.close();
  }, photo);
  const tailles = await Promise.all(
    onglets.map((p) => p.locator("main [data-fil]").count()),
  );
  const revisionLocale = () => {
    return new Promise((resolve, reject) => {
      const q = indexedDB.open("pli-courrier");
      q.onerror = () => reject(q.error);
      q.onsuccess = () => {
        const db = q.result;
        const res = db.transaction("lectures").objectStore("lectures").getAll();
        res.onsuccess = () => {
          db.close();
          resolve(
            res.result
              .filter((r) => r.groupe === "revision")
              .map((r) => r.valeur),
          );
        };
      };
    });
  };
  const revisions = await Promise.all(
    onglets.map((p) => p.evaluate(revisionLocale)),
  );
  const concordants = revisions.filter((l) =>
    l.includes(photo.revision),
  ).length;
  const instantane = Number(statuts.includes(410));
  assert.equal(tailles[0], photo.total);
  assert.equal(tailles[1], photo.total);
  console.log(
    JSON.stringify({
      onglets: concordants,
      instantane,
      doublons: tailles[0] - photo.total,
    }),
  );
} finally {
  await nav.close();
}
