// Sonde d’acceptation de la carte « Afficher les lettres HTML avec leur mise en forme » :
// une lettre commerciale fictive garde sa feuille de style, son titre de document ne
// s’affiche pas, ses images distantes attendent l’autorisation, puis son logo prend la
// taille voulue et sa bannière tient dans le cadre, proportions gardées.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";
import { relayer } from "./relais-images.mjs";

const base = process.argv[2];
const image = readFileSync(new URL("./fixtures/timbre.png", import.meta.url));
let distantes = 0;
const temoin = createServer((_req, res) => {
  distantes++;
  res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
  res.end(image);
});
await new Promise((resolve) => temoin.listen(0, "127.0.0.1", resolve));
temoin.unref();
const adresse = execFileSync(
  "python3",
  [
    "-B",
    fileURLToPath(new URL("./lettre-mise-en-forme.py", import.meta.url)),
    String(temoin.address().port),
  ],
  { encoding: "utf8" },
).trim();

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  await relayer(page, temoin, ["logo.png", "banniere.png"]);
  await connecter(page, base, adresse, adresse);
  await page.locator("main [data-fil]", { hasText: "Soldes d’hiver" }).click();
  const cadre = page.frameLocator('iframe[title="Contenu du message"]');
  const titre = cadre.locator(".titre");
  await titre.waitFor();
  const styles = Number(
    (await titre.evaluate((el) => getComputedStyle(el).color)) === "rgb(192, 57, 43)",
  );
  const titres = Number((await cadre.locator("body").textContent()).includes("Soldes d’hiver"));
  const avant = distantes;

  await page.getByRole("button", { name: /Afficher les images distantes/ }).click();
  const logo = cadre.locator('img[alt="Logo"][src]');
  const banniere = cadre.locator('img[alt="Bannière"][src]');
  for (const img of [logo, banniere]) await img.evaluate((el) => el.decode());
  const boite = (img) =>
    img.evaluate((el) => {
      const { width, height } = el.getBoundingClientRect();
      return { width, height, cadre: el.ownerDocument.documentElement.clientWidth };
    });
  const [l, b] = [await boite(logo), await boite(banniere)];
  console.log(
    JSON.stringify({
      styles,
      titres,
      avant,
      largeur: Math.round(l.width),
      hauteur: Math.round(l.height),
      rapport: Math.round(b.width / b.height),
      debordements: Number(b.width > b.cadre),
    }),
  );
} finally {
  await navigateur.close();
}
