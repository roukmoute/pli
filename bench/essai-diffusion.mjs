// Essai de la carte « Décider du cache partagé et du hub temps réel ». Trois configurations,
// au même débit et sur le même calendrier de changements : le flux SSE direct d’Axum, le hub
// Mercure, et Redis entre deux instances qui partagent la base. On mesure, pour chaque
// changement, le temps de l’écriture à l’objet visible chez chaque appareil : l’annonce
// reçue, puis `/v1/changes` qui montre le fil dans son nouvel état. Chaque essai vérifie
// aussi la portée privée et la reprise après un événement manqué.
//
// Lancement : COMPOSE_PROFILES=diffusion bash bench/avec-greenmail.sh node bench/essai-diffusion.mjs
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, createConnection } from "node:net";
import { cpus, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { setTimeout as attendre } from "node:timers/promises";

const RACINE = new URL("..", import.meta.url).pathname;
const SERVEUR =
  process.env.PLI_ESSAI_SERVEUR ?? join(RACINE, "server/target/release/webmail-server");
const ADMIN = "jeton-admin-essai-diffusion";
const MERCURE = process.env.PLI_APS_MERCURE;
const REDIS = process.env.PLI_APS_REDIS;
const EMETTEUR = "https://pli.recette.test";
const AUDIENCE = "https://mercure.recette.test/.well-known/mercure";
// Clés fictives, les mêmes que `bench/docker-compose.yml` donne au hub.
const CLES = {
  publication: "cle-de-publication-fictive-de-la-recette-pli-0001",
  abonnement: "cle-d-abonnement-fictive-de-la-recette-pli-00001",
};
// Hypothèse d’une instance personnelle : trois boîtes, deux appareils chacune, cinq
// changements par seconde. La charge haute décuple les appareils et quadruple le débit.
const CHARGES = [
  { nom: "personnelle", appareils: 2, debit: 5, changements: 300 },
  { nom: "haute", appareils: 10, debit: 20, changements: 600 },
];
const REPRISE = 5;
// Chaque tour reprend les trois configurations dans le même ordre : la charge de la machine
// pèse ainsi sur chacune, et l’écart entre tours dit la part du bruit.
const TOURS = Number(process.env.PLI_ESSAI_TOURS ?? 1);

function portLibre() {
  return new Promise((resolve, reject) => {
    const serveur = createServer();
    serveur.once("error", reject);
    serveur.listen(0, "127.0.0.1", () => {
      const { port } = serveur.address();
      serveur.close(() => resolve(port));
    });
  });
}

function quantile(valeurs, q) {
  if (valeurs.length === 0) return null;
  const tries = [...valeurs].sort((a, b) => a - b);
  return tries[Math.min(tries.length - 1, Math.ceil(q * tries.length) - 1)];
}

function resume(valeurs) {
  const arrondi = (v) => (v === null ? null : Math.round(v * 10) / 10);
  return {
    n: valeurs.length,
    mediane: arrondi(quantile(valeurs, 0.5)),
    p95: arrondi(quantile(valeurs, 0.95)),
    max: arrondi(valeurs.length ? Math.max(...valeurs) : null),
  };
}

function memoire(pid) {
  try {
    const ligne = readFileSync(`/proc/${pid}/status`, "utf8")
      .split("\n")
      .find((l) => l.startsWith("VmRSS:"));
    return Number(ligne.split(/\s+/)[1]) / 1024;
  } catch {
    return null;
  }
}

/** Une instance du service, sur sa base. Sans clé, elle ne synchronise rien. */
async function instance({ dossier, cle, diffusion = {} }) {
  const port = await portLibre();
  const env = {
    ...process.env,
    WEBMAIL_LISTEN: `127.0.0.1:${port}`,
    WEBMAIL_DATA_DIR: dossier,
    WEBMAIL_ADMIN_TOKEN: ADMIN,
    WEBMAIL_ALLOW_TEST_PROFILE: "1",
    WEBMAIL_SESSION_TTL_SECONDS: "3600",
    WEBMAIL_WEB_DIR: join(RACINE, "web/dist"),
    ...diffusion,
  };
  if (cle) env.WEBMAIL_SECRET_KEY = cle;
  else delete env.WEBMAIL_SECRET_KEY;
  if (!diffusion.WEBMAIL_DIFFUSION) delete env.WEBMAIL_DIFFUSION;
  const processus = spawn(SERVEUR, [], { env, stdio: ["ignore", "ignore", "inherit"] });
  const base = `http://127.0.0.1:${port}`;
  for (let essai = 0; essai < 200; essai++) {
    try {
      if ((await fetch(`${base}/api/v1/health`)).ok) return { base, processus };
    } catch {}
    await attendre(50);
  }
  processus.kill();
  throw new Error("L’instance ne répond pas.");
}

async function installerProfil(base) {
  const entetes = { Authorization: `Bearer ${ADMIN}` };
  const catalogue = await (await fetch(`${base}/api/admin/v1/servers`, { headers: entetes })).json();
  const profil = catalogue.presets.find((p) => p.local_test);
  profil.imap.port = Number(process.env.PLI_APS_IMAPS_PORT);
  profil.smtp.port = Number(process.env.PLI_APS_SMTPS_PORT);
  const reponse = await fetch(`${base}/api/admin/v1/servers`, {
    method: "POST",
    headers: { ...entetes, "content-type": "application/json" },
    body: JSON.stringify({
      profile: profil,
      credentials: { username: "alice@recette.test", password: "alice-test" },
    }),
  });
  if (reponse.status !== 201) throw new Error(`Profil refusé : ${reponse.status}`);
}

async function ouvrir(base, adresse, secret) {
  const reponse = await fetch(`${base}/api/v1/session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ address: adresse, password: secret }),
  });
  if (!reponse.ok) throw new Error(`Connexion refusée pour ${adresse} : ${reponse.status}`);
  const cookie = reponse.headers.get("set-cookie").split(";")[0];
  const { account_id: id } = await reponse.json();
  return { id, adresse, cookie };
}

/** Les fils de la Réception, une fois l’import arrivé à `minimum` fils. */
async function fils(base, compte, minimum) {
  for (let essai = 0; essai < 300; essai++) {
    const vue = await (
      await fetch(`${base}/api/v1/views/reception`, {
        headers: { cookie: compte.cookie, "X-Pli-Compte": String(compte.id) },
      })
    ).json();
    const liste = [...(vue.nouveaux ?? []), ...(vue.deja_vus ?? [])];
    if (liste.length >= minimum)
      return { ids: liste.map((f) => f.id), etoiles: new Map(liste.map((f) => [f.id, f.etoile])) };
    await attendre(100);
  }
  throw new Error(`Réception incomplète pour ${compte.adresse}`);
}

async function revisionActuelle(base, compte) {
  const vue = await (
    await fetch(`${base}/api/v1/views/reception`, {
      headers: { cookie: compte.cookie, "X-Pli-Compte": String(compte.id) },
    })
  ).json();
  return vue.revision;
}

/** Les événements d’un flux SSE lu par `fetch`. */
async function* evenements(reponse) {
  const lecteur = reponse.body.pipeThrough(new TextDecoderStream()).getReader();
  let tampon = "";
  for (;;) {
    const { value, done } = await lecteur.read();
    if (done) return;
    tampon += value;
    let fin = tampon.indexOf("\n\n");
    while (fin >= 0) {
      const bloc = tampon.slice(0, fin);
      tampon = tampon.slice(fin + 2);
      const evenement = { event: "message", data: "", id: null };
      for (const ligne of bloc.split("\n")) {
        const [cle, ...reste] = ligne.split(":");
        const valeur = reste.join(":").replace(/^ /, "");
        if (cle === "event") evenement.event = valeur;
        else if (cle === "data") evenement.data += valeur;
        else if (cle === "id") evenement.id = valeur;
      }
      if (evenement.data) yield evenement;
      fin = tampon.indexOf("\n\n");
    }
  }
}

/** Un appareil : un flux d’annonces, et `/v1/changes` pour voir les objets changés. */
function appareil({ compte, lecture, ouvrirFlux }) {
  const etat = {
    compte: compte.id,
    derniere: 0,
    annoncee: 0,
    vus: [],
    etrangers: 0,
    evenements: 0,
    dernierId: null,
    lectures: [],
  };
  let chaine = Promise.resolve();
  let controle;
  async function rattraper() {
    while (etat.annoncee > etat.derniere) {
      const debut = performance.now();
      const reponse = await fetch(`${lecture}/api/v1/changes?depuis=${etat.derniere}`, {
        headers: { cookie: compte.cookie, "X-Pli-Compte": String(compte.id) },
      });
      const changements = await reponse.json();
      const heure = performance.now();
      etat.lectures.push(heure - debut);
      if (changements.compte !== compte.id) etat.etrangers++;
      etat.derniere = changements.revision;
      etat.annoncee = Math.max(etat.annoncee, changements.revision);
      for (const vue of Object.values(changements.vues ?? {}))
        for (const fil of vue.modifies ?? [])
          etat.vus.push({ fil: fil.id, etoile: fil.etoile, heure });
    }
  }
  async function suivre(reponse) {
    try {
      for await (const evenement of evenements(reponse)) {
        etat.evenements++;
        etat.dernierId = evenement.id ?? etat.dernierId;
        const donnees = JSON.parse(evenement.data);
        if (donnees.compte !== compte.id) {
          etat.etrangers++;
          continue;
        }
        etat.annoncee = Math.max(etat.annoncee, donnees.revision);
        chaine = chaine.then(rattraper).catch(() => {});
      }
    } catch {}
  }
  return {
    etat,
    async demarrer(derniere, reprise) {
      if (derniere !== undefined) {
        etat.derniere = derniere;
        etat.annoncee = derniere;
      }
      controle = new AbortController();
      const reponse = await ouvrirFlux(controle.signal, reprise);
      if (!reponse.ok) throw new Error(`Flux refusé : ${reponse.status}`);
      suivre(reponse);
    },
    arreter() {
      controle?.abort();
    },
    attendre: () => chaine,
  };
}

/** Le premier moment où un appareil voit le fil dans l’état attendu après la demande. */
function latence(appareil, changement) {
  const vu = appareil.etat.vus.find(
    (v) => v.fil === changement.fil && v.etoile === changement.etoile && v.heure >= changement.t0,
  );
  return vu ? vu.heure - changement.t0 : null;
}

async function changer(base, compte, fil, etoile) {
  const t0 = performance.now();
  const reponse = await fetch(`${base}/api/v1/operations`, {
    method: "POST",
    headers: {
      cookie: compte.cookie,
      "content-type": "application/json",
      "X-Pli-Compte": String(compte.id),
    },
    body: JSON.stringify({
      id: randomUUID(),
      type: etoile ? "etoile" : "sans_etoile",
      vue: "reception",
      cibles: [fil],
    }),
  });
  await reponse.arrayBuffer();
  return { compte: compte.id, fil, etoile, t0, statut: reponse.status };
}

/** Le calendrier commun : chaque boîte à son tour, ses fils en rotation, étoile alternée. */
async function charger(base, comptes, { debit, changements }) {
  const faits = [];
  const debut = performance.now();
  for (let rang = 0; rang < changements; rang++) {
    const compte = comptes[rang % comptes.length];
    const fil = compte.fils.ids[Math.floor(rang / comptes.length) % compte.fils.ids.length];
    const etoile = !compte.fils.etoiles.get(fil);
    compte.fils.etoiles.set(fil, etoile);
    faits.push(await changer(base, compte, fil, etoile));
    const prochain = debut + ((rang + 1) * 1000) / debit;
    const reste = prochain - performance.now();
    if (reste > 0) await attendre(reste);
  }
  return faits;
}

function redis(commande) {
  const [hote, port] = REDIS.split(":");
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: hote, port: Number(port) });
    let recu = "";
    socket.on("data", (d) => {
      recu += d;
      socket.end();
    });
    socket.on("end", () => resolve(recu));
    socket.on("error", reject);
    const trame = `*${commande.length}\r\n${commande.map((a) => `$${Buffer.byteLength(a)}\r\n${a}\r\n`).join("")}`;
    socket.write(trame);
  });
}

async function statsRedis() {
  const info = await redis(["INFO", "stats"]);
  const lire = (nom) => Number(info.match(new RegExp(`${nom}:(\\d+)`))?.[1] ?? 0);
  return { hits: lire("keyspace_hits"), misses: lire("keyspace_misses") };
}

function conteneurs() {
  try {
    const sortie = execFileSync(
      "docker",
      ["stats", "--no-stream", "--format", "{{.Name}}\t{{.MemUsage}}\t{{.CPUPerc}}"],
      { encoding: "utf8" },
    );
    return sortie
      .trim()
      .split("\n")
      .filter((l) => l.startsWith(process.env.COMPOSE_PROJECT_NAME ?? "pli-"))
      .map((l) => {
        const [nom, memoire, cpu] = l.split("\t");
        return { nom: nom.replace(/^.*?-(mercure|redis|greenmail|dex)-\d+$/, "$1"), memoire, cpu };
      });
  } catch {
    return [];
  }
}

/** Les trois configurations : où écrire, où lire, et comment ouvrir un flux. */
function configurations() {
  return [
    {
      nom: "direct",
      demarrer: async (dossier, cle) => {
        const a = await instance({ dossier, cle });
        return { ecriture: a, lecture: a, instances: [a] };
      },
      flux: (lieux, compte) => (signal) =>
        fetch(`${lieux.lecture.base}/api/v1/events`, {
          headers: { cookie: compte.cookie, "X-Pli-Compte": String(compte.id) },
          signal,
        }),
    },
    {
      nom: "mercure",
      demarrer: async (dossier, cle) => {
        const a = await instance({
          dossier,
          cle,
          diffusion: {
            WEBMAIL_DIFFUSION: `mercure:${MERCURE}`,
            WEBMAIL_MERCURE_CLE_PUBLICATION: CLES.publication,
            WEBMAIL_MERCURE_CLE_ABONNEMENT: CLES.abonnement,
            WEBMAIL_MERCURE_EMETTEUR: EMETTEUR,
            WEBMAIL_MERCURE_AUDIENCE: AUDIENCE,
          },
        });
        return { ecriture: a, lecture: a, instances: [a] };
      },
      flux: (lieux, compte, sujet) => async (signal, reprise) => {
        const abonnement = await (
          await fetch(`${lieux.lecture.base}/api/v1/diffusion`, {
            headers: { cookie: compte.cookie, "X-Pli-Compte": String(compte.id) },
          })
        ).json();
        const url = new URL(abonnement.hub);
        url.searchParams.set("match", sujet ?? abonnement.sujet);
        const entetes = { Authorization: `Bearer ${abonnement.jeton}`, Accept: "text/event-stream" };
        if (reprise) entetes["Last-Event-ID"] = reprise;
        return fetch(url, { headers: entetes, signal });
      },
    },
    {
      nom: "redis",
      demarrer: async (dossier, cle) => {
        const diffusion = { WEBMAIL_DIFFUSION: `redis:${REDIS}` };
        const a = await instance({ dossier, cle, diffusion });
        return { ecriture: a, lecture: null, instances: [a], diffusion };
      },
      // La seconde instance, sans clé ni synchronisation, sert les flux et les lectures.
      completer: async (lieux, dossier) => {
        const b = await instance({ dossier, diffusion: lieux.diffusion });
        lieux.lecture = b;
        lieux.instances.push(b);
      },
      flux: (lieux, compte) => (signal) =>
        fetch(`${lieux.lecture.base}/api/v1/events`, {
          headers: { cookie: compte.cookie, "X-Pli-Compte": String(compte.id) },
          signal,
        }),
    },
  ];
}

async function essai(configuration, boites, charge) {
  const dossier = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "pli-diffusion-"));
  const cle = randomBytes(32).toString("hex");
  const lieux = await configuration.demarrer(dossier, cle);
  try {
    const ecriture = lieux.ecriture.base;
    await installerProfil(ecriture);
    const comptes = [];
    for (const boite of boites) {
      const compte = await ouvrir(ecriture, boite.adresse, boite.secret);
      compte.fils = await fils(ecriture, compte, boite.minimum);
      comptes.push(compte);
    }
    await configuration.completer?.(lieux, dossier);
    const lecture = lieux.lecture.base;
    const appareils = [];
    for (const compte of comptes) {
      const derniere = await revisionActuelle(lecture, compte);
      for (let rang = 0; rang < charge.appareils; rang++) {
        const a = appareil({ compte, lecture, ouvrirFlux: configuration.flux(lieux, compte) });
        await a.demarrer(derniere);
        appareils.push(a);
      }
    }
    // Portée privée chez Mercure : le jeton d’un compte ne lit pas le sujet d’un autre.
    let intrus = null;
    if (configuration.nom === "mercure") {
      const [premier, second] = comptes;
      const sujet = `urn:pli:compte:${second.id}:revisions`;
      intrus = appareil({ compte: premier, lecture, ouvrirFlux: configuration.flux(lieux, premier, sujet) });
      await intrus.demarrer(await revisionActuelle(lecture, premier));
    }
    await attendre(500);
    const avant = configuration.nom === "redis" ? await statsRedis() : null;
    const faits = await charger(ecriture, comptes, charge);
    await attendre(2000);
    await Promise.all(appareils.map((a) => a.attendre()));
    const latences = [];
    let manques = 0;
    for (const changement of faits)
      for (const a of appareils.filter((x) => x.etat.compte === changement.compte)) {
        const valeur = latence(a, changement);
        if (valeur === null) manques++;
        else latences.push(valeur);
      }
    const apres = configuration.nom === "redis" ? await statsRedis() : null;
    const lectures = appareils.flatMap((a) => a.etat.lectures);
    const resultat = {
      configuration: configuration.nom,
      charge: charge.nom,
      flux: appareils.length,
      debit: charge.debit,
      changements: faits.length,
      ecritures_refusees: faits.filter((f) => f.statut >= 300).length,
      latence_ms: resume(latences),
      objets_jamais_vus: manques,
      lecture_changes_ms: resume(lectures),
      portee_privee: {
        annonces_etrangeres: appareils.reduce((s, a) => s + a.etat.etrangers, 0),
        intrus_recus: intrus ? intrus.etat.evenements : null,
      },
      cache: avant && apres ? { hits: apres.hits - avant.hits, misses: apres.misses - avant.misses } : null,
      memoire_mio: lieux.instances.map((i) => Math.round(memoire(i.processus.pid))),
    };
    intrus?.arreter();
    // Reprise : un appareil coupé pendant des changements retrouve chacun d’eux.
    if (charge.nom === "personnelle") resultat.reprise = await reprendre(configuration, lieux, comptes, appareils[0]);
    if (charge.nom === "personnelle" && configuration.nom === "mercure")
      resultat.sans_jeton = (await fetch(`${MERCURE}?match=urn:pli:compte:${comptes[1].id}:revisions`)).status;
    for (const a of appareils) a.arreter();
    return resultat;
  } finally {
    for (const i of lieux.instances) i.processus.kill();
    await attendre(300);
    rmSync(dossier, { recursive: true, force: true });
  }
}

async function reprendre(configuration, lieux, comptes, appareilCoupe) {
  const compte = comptes.find((c) => c.id === appareilCoupe.etat.compte);
  appareilCoupe.arreter();
  await attendre(300);
  const dernierId = appareilCoupe.etat.dernierId;
  const faits = [];
  for (let rang = 0; rang < REPRISE; rang++) {
    const fil = compte.fils.ids[rang % compte.fils.ids.length];
    const etoile = !compte.fils.etoiles.get(fil);
    compte.fils.etoiles.set(fil, etoile);
    faits.push(await changer(lieux.ecriture.base, compte, fil, etoile));
  }
  await attendre(500);
  let rejoues = null;
  if (configuration.nom === "mercure") {
    // Le hub rejoue l’historique après le dernier identifiant reçu.
    const avant = appareilCoupe.etat.evenements;
    await appareilCoupe.demarrer(undefined, dernierId);
    await attendre(1500);
    rejoues = appareilCoupe.etat.evenements - avant;
  } else {
    await appareilCoupe.demarrer();
    await attendre(1500);
  }
  await appareilCoupe.attendre();
  // L’état final de chaque fil changé : le dernier changement le donne.
  const finals = new Map(faits.map((f) => [f.fil, f]));
  const retrouves = [...finals.values()].filter((f) => latence(appareilCoupe, f) !== null).length;
  const resultat = { changements: REPRISE, fils: finals.size, retrouves, rejoues_par_le_hub: rejoues };
  if (configuration.nom === "redis") resultat.message_perdu = await perdre(lieux, compte, appareilCoupe);
  return resultat;
}

/** Redis Pub/Sub : la seconde instance perd son abonnement, puis rattrape par la révision. */
async function perdre(lieux, compte, appareilSuivi) {
  await redis(["CLIENT", "KILL", "TYPE", "pubsub"]);
  const fil = compte.fils.ids[0];
  const etoile = !compte.fils.etoiles.get(fil);
  compte.fils.etoiles.set(fil, etoile);
  const perdu = await changer(lieux.ecriture.base, compte, fil, etoile);
  await attendre(400);
  const vuAvant = latence(appareilSuivi, perdu) !== null;
  // L’abonnement revient dans la seconde ; le changement suivant réveille le flux.
  await attendre(1500);
  const autre = compte.fils.ids[1];
  const suivant = !compte.fils.etoiles.get(autre);
  compte.fils.etoiles.set(autre, suivant);
  await changer(lieux.ecriture.base, compte, autre, suivant);
  await attendre(1000);
  await appareilSuivi.attendre();
  return { vu_sans_abonnement: vuAvant, rattrape: latence(appareilSuivi, perdu) !== null };
}

async function main() {
  if (!MERCURE || !REDIS) throw new Error("Lancez l’essai avec COMPOSE_PROFILES=diffusion.");
  const isolees = JSON.parse(execFileSync("python3", [join(RACINE, "bench/isolation.py"), "boites"], { encoding: "utf8" }));
  const boites = [
    { adresse: "alice@recette.test", secret: "alice-test", minimum: 5 },
    { adresse: isolees.premier.adresse, secret: isolees.premier.adresse, minimum: 2 },
    { adresse: isolees.second.adresse, secret: isolees.second.adresse, minimum: 2 },
  ];
  const resultats = [];
  for (let tour = 1; tour <= TOURS; tour++)
    for (const charge of CHARGES)
      for (const configuration of configurations()) {
        process.stderr.write(`Tour ${tour}, essai ${configuration.nom}, charge ${charge.nom}…\n`);
        resultats.push({ tour, ...(await essai(configuration, boites, charge)) });
      }
  const sortie = {
    date: new Date().toISOString(),
    machine: { processeur: cpus()[0]?.model, coeurs: cpus().length, memoire_gio: Math.round(totalmem() / 2 ** 30) },
    conteneurs: conteneurs(),
    resultats,
  };
  const dossier = join(RACINE, "target/essai-diffusion");
  mkdirSync(dossier, { recursive: true });
  writeFileSync(join(dossier, "resultats.json"), `${JSON.stringify(sortie, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(sortie, null, 2)}\n`);
}

await main();
