import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ouvrirNavigateur, passerVisite } from "./navigateur.mjs";

const base = process.argv[2];
const adresse = execFileSync(
	"python3",
	[
		"-B",
		fileURLToPath(new URL("./brouillons.py", import.meta.url)),
		"--preparer",
	],
	{ encoding: "utf8" },
).trim();
const navigateur = await ouvrirNavigateur();
async function connexion(page, confiance) {
	await page.goto(new URL("/reception", base).href);
	await page.getByLabel("Adresse de messagerie").fill(adresse);
	await page.getByLabel("Secret de messagerie").fill(adresse);
	if (confiance) await page.getByLabel("Appareil de confiance").check();
	await page.getByRole("button", { name: "Se connecter" }).click();
	await passerVisite(page);
	await page.getByRole("button", { name: /Fil A/ }).waitFor();
}
async function bloquer(page) {
	let libere;
	const attente = new Promise((r) => {
		libere = r;
	});
	const retenir = async (r) => {
		await attente;
		await r.continue().catch(() => {});
	};
	await page.route("**/api/v1/**", retenir);
	return async () => {
		libere();
		await page.unroute("**/api/v1/**", retenir);
	};
}
try {
	const page = await navigateur.newPage();
	page.setDefaultTimeout(10000);
	await connexion(page, true);
	const ligne = () => page.getByRole("button", { name: /Fil A/ });
	await ligne().click();
	await page.getByTitle("Contenu du message").waitFor();
	await page.waitForFunction(async () => {
		const db = await new Promise((r) => {
			const q = indexedDB.open("pli-courrier");
			q.onsuccess = () => r(q.result);
		});
		return new Promise((r) => {
			const q = db.transaction("lectures").objectStore("lectures").getAll();
			q.onsuccess = () => {
				db.close();
				r(
					q.result.some((x) => x.groupe === "corps") &&
						q.result.some((x) => x.groupe === "repere"),
				);
			};
		});
	});
	let reprendre = await bloquer(page);
	await page.reload({ waitUntil: "domcontentloaded" });
	await page
		.getByText(/Copie locale du/)
		.first()
		.waitFor();
	const corps = await page
		.getByTitle("Contenu du message")
		.getAttribute("srcdoc");
	assert.match(corps, /Lettre de l.atelier/);
	await page.goto(new URL("/reception", base).href, {
		waitUntil: "domcontentloaded",
	});
	await ligne().waitFor();
	assert.equal(
		await ligne().evaluate((el) => el === document.activeElement),
		true,
	);
	await reprendre();

	const autre = await navigateur.newPage();
	autre.setDefaultTimeout(10000);
	await connexion(autre, false);
	assert.deepEqual(await autre.evaluate(() => indexedDB.databases()), []);
	execFileSync(
		"python3",
		[
			"-B",
			"-c",
			"import sys; from screener import deliver; deliver(sys.argv[1],['Lettre de contrôle'])",
			adresse,
		],
		{ cwd: fileURLToPath(new URL(".", import.meta.url)) },
	);
	const portee = new URL("/api/v1/screener/decisions", base);
	const regle = new URL(portee);
	regle.searchParams.set("adresse", "atelier@recette.test");
	let decision;
	for (let essai = 0; essai < 100; essai++) {
		const rep = await autre.request.get(regle.href);
		if (rep.ok()) {
			decision = await rep.json();
			break;
		}
		await new Promise((r) => setTimeout(r, 150));
	}
	assert.ok(decision, "Expéditeur à trier");
	const refus = await autre.request.post(portee.href, {
		data: {
			adresse: "atelier@recette.test",
			decision: "refuse",
			revision_attendue: decision.revision,
		},
	});
	assert.equal(refus.status(), 200);
	reprendre = await bloquer(page);
	await page.addInitScript(() => {
		window.anciennes = 0;
		const verifier = () => {
			if (document.querySelector("main")?.textContent.includes("Fil A"))
				window.anciennes++;
		};
		new MutationObserver(verifier).observe(document, {
			childList: true,
			subtree: true,
		});
	});
	await page.reload({ waitUntil: "domcontentloaded" });
	await page.getByRole("heading", { name: "Réception", exact: true }).waitFor();
	assert.equal(await ligne().count(), 0);
	await Promise.all([
		page.waitForResponse((r) => r.url().includes("/api/v1/views/reception")),
		reprendre(),
	]);
	const anciennes = await page.evaluate(() => window.anciennes);
	assert.equal(anciennes, 0);
	console.log(
		JSON.stringify({
			chaudes: 2,
			anciennes,
			partages: (await autre.evaluate(() => indexedDB.databases())).length,
		}),
	);
} finally {
	await navigateur.close();
}
