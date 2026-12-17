// Gestes communs aux sondes de la rédaction personnalisée : boîtes jetables, rédaction
// d’un message, réglages de la boîte et lettres reçues par le correspondant.
import { execFileSync } from "node:child_process";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./redaction.py", import.meta.url));
export const banc = (...args) =>
  execFileSync("python3", ["-B", script, ...args], { encoding: "utf8" }).trim();

/** Les lettres reçues par la boîte, une fois qu’il y en a au moins `nombre`. */
export async function recues(adresse, nombre) {
  const fin = Date.now() + 15000;
  let lettres = [];
  while (Date.now() < fin) {
    lettres = JSON.parse(banc("recus", adresse));
    if (lettres.length >= nombre) return lettres;
    await pause(200);
  }
  throw new Error(`Lettres attendues : ${JSON.stringify(lettres)}`);
}

/**
 * Lettre acceptée par le serveur : la réponse rapide l’annonce en place, la rédaction
 * complète, refermée dès l’envoi, dans l’encart de la page d’origine.
 */
export const LETTRE_PARTIE = /^(Accepté par le serveur|Message envoyé)\.$/;
/** La rédaction réduite reste montée, cachée, avec son reçu : seul compte celui qui se voit. */
export const lettrePartie = (page) => page.getByText(LETTRE_PARTIE).filter({ visible: true }).first();

export function gestes(page, boite) {
  const bouton = (nom) => page.getByRole("button", { name: nom, exact: true });
  const corps = page.getByRole("textbox", { name: "Contenu du message" });
  return {
    bouton,
    corps,
    /** La ligne De de la rédaction ouverte. */
    ligneDe: () =>
      page.locator("form p").filter({ hasText: /^De / }).first().textContent(),
    /** Ouvre un nouveau message pour ce destinataire, avec cet objet. */
    async ecrire(destinataire, objet) {
      // Le menu mène à la rédaction depuis n’importe quel écran.
      await bouton("Menu").click();
      await page
        .getByRole("dialog")
        .getByRole("link", { name: "Écrire", exact: true })
        .click();
      await page.getByRole("heading", { name: "Écrire", level: 1 }).waitFor();
      const aQui = page.getByLabel("À", { exact: true });
      await aQui.fill(destinataire);
      await aQui.press("Enter");
      await page
        .getByRole("textbox", { name: "Objet", exact: true })
        .fill(objet);
      await corps.waitFor();
    },
    /** Écrit au début du corps, devant la signature éventuelle. */
    async saisir(texte) {
      await corps.click();
      await page.keyboard.press("Control+Home");
      await page.keyboard.type(texte);
    },
    /** Ouvre les Réglages depuis le menu de l’avatar. */
    async reglages() {
      await page.locator('header a[href="/compte"]').filter({ hasText: boite }).click();
      await page.getByRole("link", { name: "Réglages", exact: true }).click();
      await page.getByRole("heading", { name: "Réglages", level: 1 }).waitFor();
    },
    async enregistrerReglages() {
      await bouton("Enregistrer les réglages").click();
      await page.getByText("Réglages enregistrés.", { exact: true }).waitFor();
    },
    /**
     * La réponse rapide annonce sa lettre en place ; la rédaction complète, refermée dès
     * l’envoi, dans le dernier encart, celui de la lettre la plus récente.
     */
    async accepte() {
      await page
        .locator("[data-suivi-envoi]")
        .last()
        .filter({ hasText: "Message envoyé." })
        .or(page.getByText("Accepté par le serveur.", { exact: true }).filter({ visible: true }))
        .first()
        .waitFor();
    },
  };
}
