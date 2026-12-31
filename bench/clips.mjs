// La lettre du milieu a le même objet que la dernière. Le lien doit bien la désigner.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const adresse = execFileSync(
  "python3",
  ["-B", fileURLToPath(new URL("./conversation.py", import.meta.url)), "boite"],
  { encoding: "utf8" },
).trim();

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  await connecter(page, base, adresse, adresse);
  const ligne = page.locator("main [data-fil]", { hasText: "Plan du verger" });
  await ligne.click();
  const milieu = page.locator("main article").nth(1);
  const plier = milieu.locator("button[data-lettre]");
  await plier.click();
  const id = await plier.getAttribute("data-lettre");
  const cadre = milieu.locator("iframe");
  await cadre.scrollIntoViewIfNeeded();
  const extrait = "Lettre 2, ligne 1 du plan.";
  const corps = milieu.frameLocator("iframe").locator("body");
  await corps.getByText(extrait).first().waitFor();
  await corps.evaluate((body, extrait) => {
    const doc = body.ownerDocument;
    const texte = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT).nextNode();
    const debut = texte.data.indexOf(extrait);
    doc.getSelection().setBaseAndExtent(texte, debut, texte, debut + extrait.length);
  }, extrait);
  const bouton = (name) => page.getByRole("button", { name, exact: true });
  await bouton("Enregistrer le clip").click();
  const avis = page.getByText("Clip enregistré.", { exact: true });
  await avis.waitFor();
  const confirmations = await avis.count();
  await bouton("Menu").click();
  await page.getByRole("link", { name: "Clips", exact: true }).click();
  const carte = page.locator("main li").filter({ hasText: "Élise" });
  await carte.waitFor();
  await page.reload();
  await carte.waitFor();
  const extraits = Number((await carte.locator("mark").textContent()) === extrait);
  await carte.getByRole("link").click();
  await corps.getByText(extrait).first().waitFor();
  const sources = Number(new URL(page.url()).pathname.endsWith("/message/" + id));
  await bouton("Retour · Clips").click();
  await bouton("Supprimer le clip").click();
  await page.getByText("Clip supprimé. Le mail est conservé.").waitFor();
  const restants = await page.locator("main mark").count();
  await page.goto(base + "/reception");
  await ligne.click();
  await plier.waitFor();
  const lettres = await page.locator("main button[data-lettre]").count();
  console.log(JSON.stringify({ confirmations, extraits, sources, restants, lettres }));
} finally {
  await navigateur.close();
}
