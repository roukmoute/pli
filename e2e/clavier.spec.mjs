import { expect } from "@playwright/test";
import { alice, secret, test } from "./banc.mjs";

const sujet = "Réservation de salle";

// Avance à la tabulation jusqu’à l’élément visé, comme au clavier seul.
async function tabuler(page, cible, limite = 80) {
  for (let fois = 0; fois < limite; fois++) {
    if (await cible.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("La tabulation n’atteint jamais l’élément visé.");
}

test("Alice se connecte, cherche, lit, répond et archive au clavier seul", async ({ page, banc }) => {
  await page.goto(new URL("/reception", banc.base).href);
  await tabuler(page, page.getByLabel("Adresse de messagerie"));
  await page.keyboard.type(alice);
  await page.keyboard.press("Tab");
  await page.keyboard.type(secret);
  await page.keyboard.press("Enter");
  // Première connexion, jusqu’au premier choix de tri, toujours au clavier.
  for (const name of ["C’est parti !", "Suivant", "Nouveaux expéditeurs 1", "Non"]) {
    await tabuler(page, page.getByRole("button", { name, exact: true }));
    await page.keyboard.press("Enter");
  }
  await expect(page.locator("[data-fil]").first()).toBeVisible();

  // Recherche : S ouvre le champ, les lettres tapées y restent du texte.
  await page.keyboard.press("s");
  const champ = page.getByRole("searchbox");
  await expect(champ).toBeFocused();
  await page.keyboard.type("salle");
  await expect(champ).toHaveValue("salle");
  await page.keyboard.press("Enter");
  const resultats = page.locator("main [data-resultat]");
  await expect(resultats.first()).toBeVisible();
  await page.keyboard.press("j");
  await expect(resultats.first()).toBeFocused();
  await page.keyboard.press("Enter");

  // Lecture.
  await expect(page.getByRole("heading", { name: sujet, exact: true })).toBeVisible();

  // Réponse : R ouvre le corps ; « réunion », S et R y restent du texte.
  await page.keyboard.press("r");
  const corps = page.getByRole("textbox", { name: "Contenu du message" });
  await expect(corps).toBeFocused();
  const texte = "réunion sur rendez-vous, Salle R";
  await page.keyboard.type(texte);
  await expect(corps).toContainText(texte);
  await expect(page.getByRole("searchbox")).toHaveCount(0);
  await tabuler(page, page.getByRole("button", { name: "Envoyer", exact: true }));
  await page.keyboard.press("Enter");
  // Sans réglage, la réponse attend les dix secondes du délai d’annulation.
  await expect(page.getByText("Accepté par le serveur.")).toBeVisible({ timeout: 30_000 });

  // Archivage : le fil quitte la Réception, et le focus revient aux résultats, sur
  // celui qui a pris sa place.
  const archiver = page.getByRole("button", { name: "Archiver le fil" });
  await tabuler(page, archiver);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: sujet, exact: true })).toHaveCount(0);
  await expect(page.locator(":focus")).toHaveAttribute("data-resultat", /.+/);

  // Échap ferme l’aide des raccourcis et rend le focus au résultat qui l’avait.
  const avant = await page.evaluate(() => document.activeElement?.dataset.resultat);
  await page.keyboard.press("?");
  const aide = page.getByRole("dialog", { name: "Raccourcis clavier" });
  await expect(aide).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(aide).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.activeElement?.dataset.resultat)).toBe(avant);
});
