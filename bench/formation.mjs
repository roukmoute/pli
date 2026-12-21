// Le guide s’ouvre sans lire de mail. Le tri reste une action distincte.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const adresse = execFileSync(
  "python3",
  ["-B", fileURLToPath(new URL("./barre-lettre.py", import.meta.url))],
  { encoding: "utf8" },
).trim();

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  await connecter(page, base, adresse, adresse);
  const guide = page.getByRole("link", { name: "Guide du tri" });
  await page.locator("main [data-fil]").first().waitFor();
  await guide.waitFor();
  const invitations = await guide.count();

  await guide.click();
  await page.getByRole("heading", { name: "Où ranger vos mails ?" }).waitFor();
  const destinations = await page
    .getByRole("heading", { name: /^(Réception|Flux|Justificatifs)$/, level: 2 })
    .count();
  const manieres = await page
    .getByRole("heading", { name: /^Pour (un expéditeur|un seul fil)$/, level: 2 })
    .count();
  const exemples = await page.locator("main article, main [data-lettre]").count();
  const enregistrement = page.waitForResponse((r) =>
    r.url().endsWith("/api/v1/training") && r.request().method() === "POST" && r.ok()
  );
  await page.getByRole("button", { name: "Voir les nouveaux expéditeurs" }).click();
  await enregistrement;
  await page.getByRole("heading", { name: "Nouveaux expéditeurs", level: 1 }).waitFor();
  const relances = await guide.count();

  const lecture = page.waitForResponse((r) => r.url().endsWith("/api/v1/training") && r.ok());
  await page.goto(new URL("/reception", base).href);
  if (!(await (await lecture).json()).terminee) throw Error("Le guide est toujours proposé.");
  await page.locator("main [data-fil]").first().waitFor();
  const restes = await guide.count();
  console.log(JSON.stringify({ invitations, destinations, manieres, exemples, restes, relances }));
} finally {
  await navigateur.close();
}
