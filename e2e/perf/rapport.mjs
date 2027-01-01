// Rapport des mesures : médiane, p95, erreurs et conditions de chaque parcours, temps du
// navigateur, du serveur et de l’attente réseau, et le verdict de chaque budget du cahier.
// Quand le dossier du rapport en garde un plus ancien, le nouveau compare chaque p95 au sien.
// Usage : node e2e/perf/rapport.mjs <traces> <dossier du rapport> <dossier des cas lents>
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** Budgets du tableau du cahier, au 95e centile, par parcours et état du cache. */
export const BUDGETS = {
  "retour_reception/chaud": {
    titre: "Retour du fil à la Réception → première liste lisible",
    budget: 50,
    sansRequete: true,
  },
  "ouvrir_fil/chaud": {
    titre: "Ouverture d’un fil → texte de la lettre visible, corps en cache",
    budget: 100,
  },
  "supprimer/chaud": { titre: "Supprimer → ligne retirée de la liste", budget: 50 },
  "premiere_page/froid_serveur_pret": {
    titre: "Ouverture → première page lisible, caches du navigateur vides",
    budget: 1000,
  },
  "premiere_page/premier_rattachement": {
    titre: "Premier rattachement → première page lisible",
    budget: null,
  },
  "recherche/chaud": {
    titre: "Recherche → première page de résultats, 110 000 lettres",
    budget: 300,
  },
  "notification/chaud": {
    titre: "Lettre reçue par la messagerie → objet visible",
    budget: 500,
  },
  "accepter_expediteur/chaud": {
    titre: "Accepter un expéditeur → mise à jour du tri",
    budget: 50,
  },
};

const decimale = new Intl.NumberFormat("fr-FR", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const ms = (valeur) => (valeur === null ? "—" : `${decimale.format(valeur)} ms`);
const pourcent = (part) => `${Math.round(part * 100)} %`;
const ETATS = {
  chaud: "chaud",
  froid_serveur_pret: "froid, serveur prêt",
  premier_rattachement: "premier rattachement",
};
const etat = (cache) => ETATS[cache] ?? cache;
const jours = new Intl.DateTimeFormat("fr-FR", { dateStyle: "long", timeZone: "UTC" });
// Au-delà de cette hausse, un p95 plus lent que celui du rapport précédent est une régression.
const TOLERANCE = 0.1;

/** Durée d’une cellule du tableau des budgets (« 1 129,8 ms »), ou null pour « — ». */
export function lireDuree(cellule) {
  const chiffres = cellule.replace(/\s|ms$/g, "").replace(",", ".");
  return chiffres === "—" ? null : Number(chiffres);
}

/** Médiane et p95 de chaque ligne du tableau des budgets d’un rapport, par parcours et état. */
export function lireBudgets(texte) {
  const debut = texte.indexOf("## Budgets");
  const lignes = debut < 0 ? [] : texte.slice(debut).split("\n").slice(4);
  const budgets = new Map();
  for (const ligne of lignes) {
    if (!ligne.startsWith("| ")) break;
    const [parcours, etatCache, , mediane, p95] = ligne.slice(2, -2).split(" | ");
    budgets.set(`${parcours} · ${etatCache}`, {
      mediane: lireDuree(mediane),
      p95: lireDuree(p95),
    });
  }
  return budgets;
}

/** Section qui compare chaque p95 à celui du rapport précédent et nomme chaque régression. */
function comparer(resumes, precedent) {
  const lignes = resumes.map(([cle, resume]) => {
    const nom = `${BUDGETS[cle].titre} · ${etat(cle.split("/")[1])}`;
    const avant = precedent.budgets.get(nom)?.p95 ?? null;
    if (avant === null || resume.p95 === null)
      return { regression: false, texte: `| ${nom.replace(" · ", " | ")} | ${ms(avant)} | ${ms(resume.p95)} | — | non comparé |` };
    const ecart = resume.p95 / avant - 1;
    const regression = ecart > TOLERANCE;
    const signe = ecart > 0 ? "+" : "";
    const verdict = regression ? "**régression**" : ecart > 0 ? "hausse dans la tolérance" : "stable ou en baisse";
    return {
      regression,
      texte: `| ${nom.replace(" · ", " | ")} | ${ms(avant)} | ${ms(resume.p95)} | ${signe}${pourcent(ecart)} | ${verdict} |`,
    };
  });
  const regressions = lignes.filter((ligne) => ligne.regression).length;
  return [
    `## Comparaison avec le rapport du ${jours.format(new Date(precedent.jour))}`,
    "",
    `Un p95 plus lent de plus de ${pourcent(TOLERANCE)} que celui du rapport précédent est une régression ; en deçà, l’écart reste dans le bruit de deux passes. ` +
      (regressions
        ? `${regressions} parcours régresse${regressions > 1 ? "nt" : ""}.`
        : "Aucun parcours ne régresse."),
    "",
    "| Parcours | État | p95 précédent | p95 | Écart | Verdict |",
    "| --- | --- | --- | --- | --- | --- |",
    ...lignes.map((ligne) => ligne.texte),
    "",
  ];
}

/** Valeur au rang `part` (0 à 1) des valeurs triées, au rang supérieur. */
export function centile(valeurs, part) {
  if (!valeurs.length) return null;
  const triees = [...valeurs].sort((a, b) => a - b);
  return triees[Math.max(0, Math.ceil(part * triees.length) - 1)];
}

export function mediane(valeurs) {
  if (!valeurs.length) return null;
  const triees = [...valeurs].sort((a, b) => a - b);
  const milieu = Math.floor(triees.length / 2);
  return triees.length % 2 ? triees[milieu] : (triees[milieu - 1] + triees[milieu]) / 2;
}

/** Statistiques d’un groupe de traces : seules les répétitions mesurées comptent. */
export function resumer(traces) {
  const mesurees = traces.filter((t) => t.phase === "mesure");
  const reussies = mesurees.filter((t) => t.resultat === "ok");
  const durees = reussies.map((t) => t.rendu_contenu - t.clic);
  const ecarts = (champ) =>
    reussies.filter((t) => typeof t[champ] === "number").map((t) => t[champ] - t.clic);
  const decoupe = (champ) => mediane(reussies.map((t) => t.mesures?.[champ] ?? 0));
  const codes = [...new Set(mesurees.filter((t) => t.resultat !== "ok").map((t) => t.code_erreur))];
  return {
    repetitions: mesurees.length,
    mediane: mediane(durees),
    p95: centile(durees, 0.95),
    erreurs: mesurees.length ? (mesurees.length - reussies.length) / mesurees.length : 0,
    codes,
    navigateur: decoupe("cpu_navigateur_ms"),
    serveur: decoupe("serveur_ms"),
    reseau: decoupe("attente_reseau_ms"),
    notification: reussies.some((t) => t.mesures?.attente_notification_ms !== undefined)
      ? decoupe("attente_notification_ms")
      : null,
    requetes: mediane(reussies.map((t) => t.requetes_avant_rendu ?? 0)),
    octets: mediane(reussies.map((t) => t.octets ?? 0)),
    cacheUtile: reussies.length
      ? reussies.filter((t) => !t.requetes_avant_rendu).length / reussies.length
      : 0,
    confirmation: ecarts("confirmation_distante"),
    autresOnglets: ecarts("autres_onglets"),
    enCours: reussies.filter((t) => t.progression?.import_en_cours).length,
    lents: reussies.filter((t) => t.rendu_contenu - t.clic > centile(durees, 0.95)),
  };
}

/** Cause probable d’un budget manqué : la part du temps qui domine, puis les écarts. */
function cause(resume, budget) {
  const parts = [
    ["l’attente réseau (aller-retour imposé, requêtes avant le rendu)", resume.reseau],
    ["le temps du serveur", resume.serveur],
    ["le travail du navigateur (scripts et rendu)", resume.navigateur],
    ["l’attente de la notification (messagerie, serveur et flux d’événements)", resume.notification],
  ]
    .filter(([, duree]) => duree !== null)
    .sort((a, b) => b[1] - a[1]);
  const raisons = [`surtout ${parts[0][0]}, ${ms(parts[0][1])} en médiane`];
  if (budget.sansRequete && resume.cacheUtile < 1)
    raisons.push(`une requête a précédé le rendu dans ${pourcent(1 - resume.cacheUtile)} des cas`);
  if (resume.erreurs) raisons.push(`erreurs : ${resume.codes.join(", ")}`);
  return raisons.join(" ; ");
}

export function verdict(resume, budget) {
  if (budget.budget === null) return { texte: "sans budget, mesuré à part", atteint: null };
  const tenu =
    resume.p95 !== null &&
    resume.p95 < budget.budget &&
    !resume.erreurs &&
    (!budget.sansRequete || resume.cacheUtile === 1);
  return tenu
    ? { texte: "atteint", atteint: true }
    : { texte: `manqué — cause probable : ${cause(resume, budget)}`, atteint: false };
}

function conditionsLisibles(c) {
  return (
    `jeu ${c.jeu}, cache ${etat(c.cache)}, ${c.fournisseur}, ${c.navigateur}, ${c.appareil}, ` +
    `fenêtre ${c.fenetre_px.join(" × ")} px, réseau ${c.reseau.reception_mbit_s} Mbit/s en ` +
    `réception, ${c.reseau.envoi_mbit_s} Mbit/s en envoi, ${c.reseau.rtt_ms} ms d’aller-retour`
  );
}

function section(cle, budget, resume, conditions) {
  const lignes = [
    `### ${budget.titre} (${etat(cle.split("/")[1])})`,
    "",
    `- Conditions : ${conditionsLisibles(conditions)}.`,
    `- ${resume.repetitions} répétitions mesurées après échauffement : médiane ${ms(resume.mediane)}, ` +
      `p95 ${ms(resume.p95)}, erreurs ${pourcent(resume.erreurs)}` +
      `${resume.codes.length ? ` (${resume.codes.join(", ")})` : ""}.`,
    resume.notification === null
      ? `- Temps du navigateur, du serveur et de l’attente réseau (médianes) : ` +
        `${ms(resume.navigateur)}, ${ms(resume.serveur)}, ${ms(resume.reseau)}.`
      : `- Temps du navigateur, du serveur, de l’attente réseau et de l’attente de la ` +
        `notification (médianes) : ${ms(resume.navigateur)}, ${ms(resume.serveur)}, ` +
        `${ms(resume.reseau)}, ${ms(resume.notification)}.`,
    `- Requêtes avant le rendu (médiane) : ${resume.requetes} ; volume transféré (médiane) : ` +
      `${decimale.format(resume.octets / 1024)} Kio ; cache utile : ${pourcent(resume.cacheUtile)}.`,
  ];
  if (resume.confirmation.length)
    lignes.push(
      `- Confirmation distante : médiane ${ms(mediane(resume.confirmation))}, ` +
        `p95 ${ms(centile(resume.confirmation, 0.95))}.`,
    );
  if (resume.autresOnglets.length)
    lignes.push(
      `- Mise à jour d’un autre onglet : médiane ${ms(mediane(resume.autresOnglets))}, ` +
        `p95 ${ms(centile(resume.autresOnglets, 0.95))}.`,
    );
  if (cle === "premiere_page/premier_rattachement")
    lignes.push(
      `- Import encore en cours à la première ligne lisible : ${resume.enCours} répétition` +
        `${resume.enCours > 1 ? "s" : ""} sur ${resume.repetitions}.`,
    );
  const budgetTexte = budget.budget === null ? "aucun" : `${budget.budget} ms au p95`;
  lignes.push(`- Budget : ${budgetTexte} ; ${verdict(resume, budget).texte}.`, "");
  return lignes.join("\n");
}

/** Le rapport en Markdown, et les traces des cas lents de chaque parcours. */
export function rediger(traces, contexte, precedent) {
  const groupes = new Map();
  for (const trace of traces) {
    const cle = `${trace.parcours}/${trace.conditions.cache}`;
    if (!groupes.has(cle)) groupes.set(cle, []);
    groupes.get(cle).push(trace);
  }
  // Dans l’ordre du tableau du cahier.
  const ordre = Object.keys(BUDGETS);
  const resumes = [...groupes]
    .filter(([cle]) => BUDGETS[cle])
    .sort(([a], [b]) => ordre.indexOf(a) - ordre.indexOf(b))
    .map(([cle, groupe]) => [cle, resumer(groupe), groupe[0].conditions]);
  const tableau = resumes.map(([cle, resume]) => {
    const budget = BUDGETS[cle];
    const atteint = verdict(resume, budget).atteint;
    const mot = atteint === null ? "sans budget" : atteint ? "atteint" : "manqué";
    return `| ${budget.titre} | ${etat(cle.split("/")[1])} | ${resume.repetitions} | ${ms(resume.mediane)} | ${ms(resume.p95)} | ${budget.budget === null ? "—" : `${budget.budget} ms`} | ${mot} |`;
  });
  const m = contexte.machine;
  const texte = [
    `# Mesures des budgets de latence du ${jours.format(new Date(contexte.date))}`,
    "",
    `Version \`${contexte.version}\`, ${contexte.navigateur} sans écran, ${contexte.fournisseur}, ` +
      `Node ${contexte.node}. Machine : ${m.processeur}, ${m.coeurs} cœurs, ${m.memoire_gio} Gio, ${m.systeme}. ` +
      `Réseau imposé : ${contexte.reseau.reception_mbit_s} Mbit/s en réception, ` +
      `${contexte.reseau.envoi_mbit_s} Mbit/s en envoi, ${contexte.reseau.rtt_ms} ms d’aller-retour.`,
    ...(contexte.fonctions ? ["", `Fonctions activées : ${contexte.fonctions.join(", ")}.`] : []),
    "",
    "## Budgets",
    "",
    "| Parcours | État | Répétitions | Médiane | p95 | Budget | Verdict |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...tableau,
    "",
    ...(precedent ? comparer(resumes, precedent) : []),
    "## Détail par parcours",
    "",
    ...resumes.map(([cle, resume, conditions]) => section(cle, BUDGETS[cle], resume, conditions)),
    "## Méthode",
    "",
    "- Chaque mesure va du geste (clic, touche, envoi de la lettre ou début de la navigation) à la frame peinte après que le contenu visé est visible ; un squelette de chargement ne termine aucune mesure. Le corps d’une lettre, dans un cadre isolé, compte au chargement du cadre qui porte son texte.",
    "- Dix répétitions d’échauffement précèdent les répétitions mesurées ; elles restent dans les traces, hors des statistiques. Le p95 est la valeur au rang supérieur du 95e centile.",
    "- Le temps du serveur vient de l’en-tête `Server-Timing` de chaque réponse, placé juste avant le début de celle-ci. L’attente réseau est le reste du temps où une requête était en vol, le temps du navigateur le reste de la durée ; les requêtes simultanées ne comptent qu’une fois. Pour une réaction locale qui n’attend pas le serveur, une requête en vol compte quand même : ce découpage est une borne, pas un chemin critique.",
    "- Pour une lettre arrivée, le temps passé avant la première requête du navigateur est l’attente de la notification : la messagerie la signale au serveur (IDLE), qui la synchronise et l’annonce par son flux d’événements.",
    "- La confirmation distante va du geste à la réponse du serveur à l’action ; la mise à jour d’un autre onglet, du geste à la disparition de la même entrée dans un second onglet de la session.",
    "- Le délai entre l’arrivée d’une lettre chez la messagerie et sa notification au serveur n’est pas observable depuis le navigateur : la mesure part de la fin de l’envoi SMTP.",
    "- Les traces des cas plus lents que le p95 sont conservées, sans donnée privée, avec ce rapport.",
    "",
  ].join("\n");
  const lents = resumes.map(([cle, resume]) => [cle.replace("/", "-"), resume.lents]);
  return { texte, lents, resumes };
}

async function lireTraces(dossier) {
  const fichiers = (await readdir(dossier)).filter((f) => f.endsWith(".jsonl")).sort();
  const traces = [];
  for (const fichier of fichiers) {
    const texte = await readFile(join(dossier, fichier), "utf8");
    traces.push(...texte.split("\n").filter(Boolean).map((ligne) => JSON.parse(ligne)));
  }
  return traces;
}

/** Le rapport le plus récent d’un jour antérieur du dossier, s’il en garde un. */
async function rapportPrecedent(sortie, jour) {
  const anciens = (await readdir(sortie))
    .map((fichier) => /^rapport-(\d{4}-\d{2}-\d{2})\.md$/.exec(fichier)?.[1])
    .filter((date) => date && date < jour)
    .sort();
  const dernier = anciens.at(-1);
  if (!dernier) return undefined;
  const texte = await readFile(join(sortie, `rapport-${dernier}.md`), "utf8");
  return { jour: dernier, budgets: lireBudgets(texte) };
}

async function principal([traces, sortie, lents]) {
  if (!traces || !sortie || !lents)
    throw new Error("Usage : rapport.mjs <traces> <dossier du rapport> <dossier des cas lents>");
  const contexte = JSON.parse(await readFile(join(traces, "conditions.json"), "utf8"));
  contexte.jour = contexte.date.slice(0, 10);
  await mkdir(sortie, { recursive: true });
  const precedent = await rapportPrecedent(sortie, contexte.jour);
  const { texte, lents: lentes } = rediger(await lireTraces(traces), contexte, precedent);
  const rapport = join(sortie, `rapport-${contexte.jour}.md`);
  await writeFile(rapport, texte);
  const dossier = join(lents, contexte.jour);
  await mkdir(dossier, { recursive: true });
  for (const [nom, cas] of lentes)
    await writeFile(join(dossier, `lents-${nom}.jsonl`), cas.map((t) => `${JSON.stringify(t)}\n`).join(""));
  console.log(rapport);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await principal(process.argv.slice(2));
