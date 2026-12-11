// Instrumentation des pages chronométrées, découpage de chaque mesure et traces au format
// de bench/README.md (« Écrire une trace de mesure »).
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Profil réseau imposé à chaque page mesurée. */
export const RESEAU = { reception_mbit_s: 10, envoi_mbit_s: 2, rtt_ms: 80 };
// Réglables pour une mise au point rapide ; le rapport compte les répétitions faites.
export const ECHAUFFEMENT = Number(process.env.PLI_PERF_ECHAUFFEMENT || 10);
export const REPETITIONS = Number(process.env.PLI_PERF_REPETITIONS || 100);

/**
 * Prépare une page avant son premier chargement : un tampon de Resource Timing assez
 * grand pour toutes les répétitions, le journal des appels `fetch` (méthode, adresse,
 * début, réception de la réponse) qui date les confirmations distantes, et les aides de
 * chronométrage en page.
 */
export async function instrumenter(page) {
  await page.addInitScript(() => {
    performance.setResourceTimingBufferSize(1_000_000);
    /** Un élément de `selecteur`, contenant `texte`, occupe une place à l’écran. */
    window.__visible = (selecteur, texte = "") =>
      Array.from(document.querySelectorAll(selecteur)).some(
        (el) => el.textContent.includes(texte) && el.getBoundingClientRect().height > 0,
      );
    /**
     * Déclenche le geste, puis attend la frame peinte après la condition. Un échec
     * rejette avec un code stable pour message.
     */
    window.__mesurer = (element, declencher, terminee, delai = 10_000) =>
      new Promise((resoudre, rejeter) => {
        const clic = performance.now();
        declencher(element);
        const verifier = () => {
          if (terminee(clic))
            requestAnimationFrame((rendu) =>
              resoudre({
                clic,
                rendu_contenu: rendu,
                origine_utc: new Date(performance.timeOrigin).toISOString(),
              }),
            );
          else if (performance.now() - clic > delai) rejeter(new Error("rendu_absent"));
          else requestAnimationFrame(verifier);
        };
        requestAnimationFrame(verifier);
      });
    /** Frame peinte après l’apparition d’un élément visible, sans geste préalable. */
    window.__guetter = (selecteur, texte, delai = 20_000) =>
      new Promise((resoudre, rejeter) => {
        const debut = performance.now();
        const verifier = () => {
          if (window.__visible(selecteur, texte)) requestAnimationFrame(resoudre);
          else if (performance.now() - debut > delai) rejeter(new Error("arrivee_absente"));
          else requestAnimationFrame(verifier);
        };
        requestAnimationFrame(verifier);
      });
    // Un cadre de lettre (sandbox, sans origine) se date par son chargement.
    window.__charges = [];
    document.addEventListener(
      "load",
      (evenement) => {
        if (evenement.target instanceof HTMLIFrameElement)
          window.__charges.push({
            temps: performance.now(),
            texte: evenement.target.srcdoc || "",
          });
      },
      true,
    );
    const lire = window.fetch.bind(window);
    window.__appels = [];
    window.fetch = async (ressource, options = {}) => {
      const requete = ressource instanceof Request ? ressource : null;
      const appel = {
        url: String(requete ? requete.url : ressource),
        methode: String(options.method || requete?.method || "GET").toUpperCase(),
        debut: performance.now(),
        fin: null,
        statut: null,
      };
      window.__appels.push(appel);
      try {
        const reponse = await lire(ressource, options);
        appel.statut = reponse.status;
        return reponse;
      } finally {
        appel.fin = performance.now();
      }
    };
  });
}

/** Impose à la page le profil réseau de référence (protocole DevTools de Chromium). */
export async function brider(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: RESEAU.rtt_ms,
    downloadThroughput: (RESEAU.reception_mbit_s * 1_000_000) / 8,
    uploadThroughput: (RESEAU.envoi_mbit_s * 1_000_000) / 8,
  });
  return cdp;
}

/**
 * Découpe une répétition, du geste au rendu : requêtes parties entre les deux, octets
 * transférés, temps du serveur (en-tête Server-Timing, placé juste avant le début de
 * chaque réponse), attente réseau (le reste du temps où une requête était en vol) et
 * temps propre au navigateur (le reste). Les intervalles qui se chevauchent ne comptent
 * qu’une fois. Pour un événement venu d’ailleurs (`externe`), le temps passé avant la
 * première requête est l’attente de la notification, pas un travail du navigateur.
 */
export function decouper(page, clic, rendu, externe = false) {
  return page.evaluate(
    ([clic, rendu, externe]) => {
      const entrees = performance
        .getEntriesByType("resource")
        .filter((e) => e.startTime >= clic && e.startTime < rendu);
      const reunion = (intervalles) => {
        let total = 0;
        let fin = -Infinity;
        for (const [debut, arret] of [...intervalles].sort((a, b) => a[0] - b[0])) {
          if (arret <= fin) continue;
          total += arret - Math.max(debut, fin);
          fin = arret;
        }
        return total;
      };
      const arret = (e) => Math.min(e.responseEnd || rendu, rendu);
      const enVol = reunion(entrees.map((e) => [e.startTime, arret(e)]));
      const serveur = reunion(
        entrees.map((e) => {
          const duree = e.serverTiming?.find((t) => t.name === "app")?.duration || 0;
          const reponse = Math.min(e.responseStart || arret(e), arret(e));
          return [Math.max(e.startTime, reponse - duree), reponse];
        }),
      );
      const premiere = entrees.length
        ? Math.min(...entrees.map((e) => e.startTime))
        : rendu;
      const notification = externe ? premiere - clic : 0;
      return {
        requetes_avant_rendu: entrees.length,
        octets: entrees.reduce((somme, e) => somme + (e.transferSize || 0), 0),
        mesures: {
          cpu_navigateur_ms: Math.max(0, rendu - clic - enVol - notification),
          serveur_ms: serveur,
          attente_reseau_ms: enVol - serveur,
          ...(externe ? { attente_notification_ms: notification } : {}),
        },
      };
    },
    [clic, rendu, externe],
  );
}

/** Attend que la page soit au repos avant un geste : aucun travail en cours du rendu. */
export function repos(page) {
  return page.evaluate(
    () =>
      new Promise((resoudre) =>
        requestIdleCallback(() => requestAnimationFrame(() => resoudre()), {
          timeout: 2000,
        }),
      ),
  );
}

/** Fin de la réponse au premier appel parti après `depuis` vers cette adresse. */
export async function confirmation(page, depuis, methode, motif, delai = 15_000) {
  const fin = await page.waitForFunction(
    ([depuis, methode, source]) => {
      const motif = new RegExp(source);
      const appel = window.__appels.find(
        (a) => a.debut >= depuis && a.methode === methode && motif.test(a.url) && a.fin,
      );
      return appel ? appel.fin : false;
    },
    [depuis, methode, motif.source],
    { timeout: delai },
  );
  return fin.jsonValue();
}

/** Code d’erreur stable d’un tour qui échoue : celui que la page a rejeté, sinon sa nature. */
function codeDe(erreur) {
  const code = /\b(rendu_absent|arrivee_absente|contenu_absent)\b/.exec(
    String(erreur?.message),
  );
  if (code) return code[1];
  return erreur?.name === "TimeoutError" ? "delai_depasse" : "echec_du_parcours";
}

/**
 * Répète un parcours : des tours d’échauffement, puis les tours mesurés. Un tour qui
 * échoue garde sa trace, avec un code d’erreur et des étapes nulles.
 */
export async function repeter(parcours, conditions, tour, nombre = REPETITIONS) {
  const traces = [];
  for (let rang = 0; rang < ECHAUFFEMENT + nombre; rang += 1) {
    const phase = rang < ECHAUFFEMENT ? "echauffement" : "mesure";
    const commun = { version: 1, parcours, conditions, phase };
    try {
      const mesure = await tour(rang);
      traces.push({ ...commun, confirmation_distante: null, ...mesure, resultat: "ok" });
    } catch (erreur) {
      traces.push({
        ...commun,
        origine_utc: null,
        clic: null,
        rendu_contenu: null,
        confirmation_distante: null,
        resultat: "erreur",
        code_erreur: codeDe(erreur),
      });
    }
  }
  return traces;
}

/** Écrit les traces d’un parcours, une répétition par ligne. */
export async function ecrire(dossier, nom, traces) {
  await mkdir(dossier, { recursive: true });
  await writeFile(
    join(dossier, `${nom}.jsonl`),
    `${traces.map((t) => JSON.stringify(t)).join("\n")}\n`,
  );
}
