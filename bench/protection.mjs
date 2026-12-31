import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connecter } from "./navigateur.mjs";

export async function verifierProtection(page, base) {
  const fichier = (nom) => fileURLToPath(new URL(nom, import.meta.url));
  const adresse = execFileSync("python3", ["-B", fichier("lettre-mise-en-forme.py"), "0", "traceurs"], {
    encoding: "utf8",
  }).trim();
  const origine = new URL(base).origin;
  const images = [];
  let fuites = 0;
  await page.route("**/*", async (route) => {
    const requete = route.request();
    const url = new URL(requete.url());
    if (url.origin !== origine) {
      fuites++;
      return route.abort();
    }
    if (!url.pathname.includes("/remote-images/")) return route.continue();
    assert.equal(requete.method(), "POST");
    assert.equal(requete.postData(), "null");
    images.push(url.pathname.split("/").at(-1));
    return route.fulfill({ path: fichier("fixtures/timbre.png"), contentType: "image/png" });
  });

  await connecter(page, base, adresse, adresse);
  await page.locator("main [data-fil]", { hasText: "Soldes d’hiver" }).click();
  const cadre = page.frameLocator('iframe[title="Contenu du message"]');
  await cadre.getByText(/Le catalogue est prêt/).waitFor();
  const bouton = page.getByRole("button", { name: /Traceur espion bloqué dans ce fil/ });
  await bouton.click();
  const explication = page.getByText(/SparkPost/);
  await explication.waitFor();
  const services = await explication.filter({ hasText: /Boutique.*Service non identifié/ }).count();
  const rect = await explication.boundingBox();
  assert(rect && rect.x >= 0 && rect.x + rect.width <= page.viewportSize().width);
  await bouton.click();
  await explication.waitFor({ state: "hidden" });
  await bouton.click();
  await page.keyboard.press("Escape");
  await explication.waitFor({ state: "hidden" });

  const avant = images.length;
  await page.getByRole("button", { name: /Afficher les images distantes/ }).click();
  await cadre.locator('img[alt="Catalogue"][src]').evaluate((img) => img.decode());
  assert.equal(await cadre.locator("img[src]").count(), 1);
  assert.deepEqual(images, ["0"]);
  return {
    bandeaux: await bouton.count(),
    insignes: await page.getByTitle("Traceur bloqué dans ce message").count(),
    services, avant, illustrations: images.length, fuites,
  };
}
