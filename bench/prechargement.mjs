import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const chemin = (nom) => fileURLToPath(new URL(nom, import.meta.url));
const banc = (...args) =>
	execFileSync("python3", ["-B", chemin("./prechargement.py"), ...args], {
		encoding: "utf8",
	}).trim();
const adresse = banc("--preparer", "10000");
// Jeton d’administration et identifiants fictifs du seul service de recette.
const JETON = "jeton-fictif-acceptation";
const TEMOIN = { username: "alice@recette.test", password: "alice-test" };
// Objets d’un lot d’en-têtes de l’indexation de l’historique.
const ENTETES =
	"(UID ENVELOPE FLAGS INTERNALDATE RFC822.SIZE BODYSTRUCTURE BODY.PEEK[HEADER.FIELDS (REFERENCES)])";

// Le relais journalise chaque commande IMAP du webmail et sa réponse finale.
const relais = spawn("python3", ["-B", chemin("./relais_journal.py")], {
	stdio: ["ignore", "pipe", "inherit"],
});
const lignes = createInterface({ input: relais.stdout });
const journal = [];
const port = await new Promise((retenir) => lignes.once("line", retenir));
lignes.on("line", (ligne) => journal.push(JSON.parse(ligne)));
const lots = () =>
	journal
		.filter(
			(e) =>
				e.commande?.startsWith("UID FETCH ") && e.commande.endsWith(ENTETES),
		)
		.map((e) => e.t);
const recuperations = (id) =>
	journal.filter(
		(e) => e.commande === `UID FETCH ${id.split("-").at(-1)} (UID BODY.PEEK[])`,
	);

async function attendre(lire, accepte, delai = 30000) {
	const fin = Date.now() + delai;
	let valeur;
	do {
		valeur = await lire();
		if (accepte(valeur)) return valeur;
		await pause(50);
	} while (Date.now() < fin);
	throw new Error(`Résultat attendu : ${JSON.stringify(valeur)}`);
}

const navigateur = await ouvrirNavigateur();
try {
	const page = await navigateur.newPage();
	page.setDefaultTimeout(12000);
	const api = (route) => new URL(`/api/v1${route}`, base).href;
	const lire = async (route) => (await page.request.get(api(route))).json();
	const fils = (vue) => [...vue.nouveaux, ...vue.deja_vus];

	// La lecture IMAP du profil en service passe désormais par le relais.
	const serveurs = new URL("/api/admin/v1/servers", base).href;
	const autorisation = { Authorization: `Bearer ${JETON}` };
	const catalogue = await (
		await page.request.get(serveurs, { headers: autorisation })
	).json();
	const { id, ...profil } = catalogue.servers.find((s) => s.active);
	const bascule = await page.request.put(`${serveurs}/${id}`, {
		headers: autorisation,
		data: {
			profile: { ...profil, imap: { ...profil.imap, port: Number(port) } },
			credentials: TEMOIN,
		},
	});
	assert.equal(bascule.status(), 200, await bascule.text());

	// La connexion lance l’indexation des dix mille lettres anciennes.
	await connecter(page, base, adresse, adresse);
	const vue = await attendre(
		() => lire("/views/reception"),
		(v) =>
			lots().length >= 4 &&
			v.couverture?.import_en_cours === true &&
			fils(v).some((f) => f.objet === "Archive 9999"),
	);
	const trouver = (objet) => fils(vue).find((f) => f.objet.endsWith(objet));

	// Une lecture demandée pendant l’indexation ne laisse partir aucun lot avant sa fin.
	const archive = trouver("Archive 9999").message;
	const lecture = await page.request.get(api(`/messages/${archive}`));
	assert.equal((await lecture.json()).etat, "disponible");
	const [demande] = recuperations(archive);
	const debut = journal.find((e) => e.c === demande.c).t;
	const { t: fin } = await attendre(
		async () =>
			journal.find((e) => e.c === demande.c && e.tag === demande.tag && e.fin),
		Boolean,
	);
	await attendre(
		async () => lots().filter((t) => t > fin).length,
		(n) => n > 0,
	);
	const pendant = lots().filter((t) => t >= debut && t <= fin).length;
	const servies = Number(lots().some((t) => t < debut) && pendant === 0);

	// Deux demandes simultanées du même corps n’en récupèrent qu’un.
	const partagee = trouver("Lettre partagée").message;
	const demandes = await Promise.all(
		[0, 1].map(() => page.request.get(api(`/messages/${partagee}`))),
	);
	for (const reponse of demandes)
		assert.equal((await reponse.json()).etat, "disponible");

	// Un corps préchargé reste non lu, dans le webmail comme sur la messagerie.
	const simple = trouver("Lettre simple");
	const precharge = await page.request.get(
		api(`/messages/${simple.message}?prechargement=1`),
	);
	assert.equal((await precharge.json()).etat, "disponible");
	const entetes = await lire(`/threads/${encodeURIComponent(simple.id)}`);
	const webmail = Number(
		entetes.find((e) => e.id === simple.message)?.non_lu === true,
	);
	const imap = Number(
		JSON.parse(banc("--lue", adresse, "Lettre simple")) === false,
	);

	// Une lettre lourde n’est jamais préchargée : elle attend qu’on l’ouvre.
	const lourde = trouver("Lettre lourde").message;
	const refus = await page.request.get(
		api(`/messages/${lourde}?prechargement=1`),
	);
	assert.equal(refus.status(), 413, await refus.text());
	const lourdes = recuperations(lourde).length;
	const ouverte = await (
		await page.request.get(api(`/messages/${lourde}`))
	).json();
	const ouvertes = Number(ouverte.etat === "disponible");

	// Au clavier, la voisine de la lettre lue se précharge au repos, sauf en économie
	// de données.
	const filA = trouver("Fil A").id;
	async function precharges(contexte) {
		const onglet = await contexte.newPage();
		onglet.setDefaultTimeout(12000);
		await connecter(onglet, base, adresse, adresse);
		const parties = [];
		onglet.on("request", (r) => {
			if (r.url().includes("prechargement=1")) parties.push(r.url());
		});
		await onglet.goto(new URL(`/fil/${encodeURIComponent(filA)}`, base).href);
		await onglet.getByRole("heading", { name: "Re: Fil A" }).waitFor();
		await onglet.keyboard.press("ArrowDown");
		await pause(1500);
		return parties.length;
	}
	const clavier = await precharges(await navigateur.newContext());
	const econome = await navigateur.newContext();
	await econome.addInitScript(() =>
		Object.defineProperty(Navigator.prototype, "connection", {
			configurable: true,
			get: () => ({ saveData: true, effectiveType: "4g" }),
		}),
	);
	const economie = await precharges(econome);

	console.log(
		JSON.stringify({
			servies,
			recuperations: recuperations(partagee).length,
			webmail,
			imap,
			clavier,
			economie,
			lourdes,
			ouvertes,
		}),
	);
} finally {
	await navigateur.close();
	relais.kill();
}
