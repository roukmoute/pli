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
const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
try {
  page.setDefaultTimeout(15000);
  await connecter(page, base, adresse, adresse);
  const bouton = (name) => page.getByRole("button", { name, exact: true });
  const valider = async (champ, nom) => {
    await page.getByRole("textbox", { name: champ }).fill(nom);
    await bouton("Enregistrer").click();
  };
  const ligne = page.locator("main [data-fil]", { hasText: "Plan du verger" });
  await ligne.waitFor();
  await bouton("Menu").click();
  await page.getByRole("link", { name:"Tous les workflows", exact:true }).click();
  await page.getByText("suivre leur progression").waitFor();
  await bouton("Créer un workflow").click();
  await valider("Nom du workflow","Commandes");
  await bouton("Options · Sans titre").click();
  await bouton("Modifier cette étape").click();
  await valider("Nom de l’étape","Demandes");
  await bouton("Options · Demandes").waitFor();
  await bouton("Ajouter une étape").click();
  await valider("Nom de l’étape","Livraisons");
  await bouton("Options · Livraisons").waitFor();
  const url = page.url();
  await page.reload();
  await bouton("Options · Livraisons").waitFor();
  const etapes = await page.locator("main h2").filter({hasText:/^(Demandes|Livraisons)$/}).count();

  await page.goto(base+"/reception");
  await ligne.click();
  await bouton("Plus").click();
  await bouton("Ajouter le fil à un workflow").click();
  await page.getByRole("dialog").getByRole("button",{name:/Commandes/}).click();
  const badge = page.getByRole("link", { name:"Commandes" });
  await badge.waitFor();
  await page.goto(base+"/reception");
  await ligne.getByText("Commandes",{exact:true}).waitFor();
  const pastilles = await ligne.getByText("Commandes",{exact:true}).count();
  await page.goto(url);
  const demandes = page.getByRole("region",{name:"Demandes"});
  const livraisons = page.getByRole("region",{name:"Livraisons"});
  const fiche = livraisons.getByRole("article");
  await demandes.getByRole("article").dragTo(livraisons);
  await fiche.waitFor();
  const depart = await demandes.getByRole("article").count();
  await page.reload();
  await fiche.waitFor();
  const arrivee = await fiche.count();
  await page.setViewportSize({width:390,height:844});
  await fiche.scrollIntoViewIfNeeded();
  await fiche.getByRole("button",{name:/Plan du verger/}).click();
  await badge.waitFor();
  const progression = Number(await page.getByRole("combobox",{name:/Commandes/}).locator("option:checked").textContent()==="Livraisons");
  await page.goBack();
  await bouton("Options du workflow").click();
  await bouton("Supprimer ce workflow").click();
  await bouton("Supprimer ce workflow").click();
  await page.getByText("suivre leur progression").waitFor();
  const tableaux = await page.locator('main a[href^="/workflows/"]').count();
  await page.goto(base + "/reception");
  await ligne.click();
  await page.locator("main button[data-lettre]").first().waitFor();
  const lettres = await page.locator("main button[data-lettre]").count();
  console.log(JSON.stringify({etapes,pastilles,depart,arrivee,progression,tableaux,lettres}));
} finally {
  await navigateur.close();
}
