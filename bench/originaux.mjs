import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { attendreDepot, connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const sonde = fileURLToPath(new URL("./originaux.py", import.meta.url));
const imap = (...args) => execFileSync("python3", ["-B", sonde, ...args], {encoding:"utf8"}).trim();
const adresse = imap("--preparer");
const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage();
  page.setDefaultTimeout(9000);
  await connecter(page, base, adresse, adresse);
  await page.getByRole("button",{name:/Dernier billet/}).click();
  await page.getByTitle("Contenu du message").waitFor();
  const menu = page.getByLabel("Plus · Actions pour ce message · Premier billet", {exact:true});
  const carte = page.getByRole("article").filter({has:menu});
  const avant = JSON.parse(imap(adresse,"INBOX"));
  assert.equal(avant.lu,false);
  const position = async () => (await page.getByTitle("Contenu du message").boundingBox()).y;
  const debut = await position();
  await menu.click();
  const actions = carte.getByRole("group",{name:"Actions pour ce message"});
  await actions.waitFor();
  const principales = await actions.getByRole("button",{name:/^(Répondre|Transférer)$/}).count();
  const decalage = Math.abs(await position() - debut);
  await page.getByRole("heading",{level:1}).click();
  await actions.waitFor({state:"hidden"});
  const ouverts = await actions.count();
  await menu.click();
  await carte.getByRole("button",{name:"Afficher les en-têtes"}).click();
  const panneau = carte.getByRole("region",{name:"Afficher les en-têtes"});
  const texte = await panneau.locator("pre").innerText();
  assert.match(texte,/Subject: Premier billet/);
  assert.doesNotMatch(texte,/Lettre de l.atelier/);
  await panneau.getByRole("button",{name:"Fermer",exact:true}).click();
  assert.equal(await menu.evaluate(el => el === document.activeElement),true);
  await menu.click();
  const [telecharge] = await Promise.all([page.waitForEvent("download"),carte.getByRole("link",{name:"Télécharger l’EML"}).click()]);
  const empreinte = createHash("sha256").update(await readFile(await telecharge.path())).digest("hex");
  assert.equal(empreinte, avant.empreinte);
  await menu.click();
  const [fenetre] = await Promise.all([page.waitForEvent("popup"),carte.getByRole("link",{name:"Ouvrir séparément"}).click()]);
  await fenetre.getByRole("heading",{name:"Premier billet",exact:true}).waitFor();
  await fenetre.getByTitle("Contenu du message").waitFor();
  assert.equal(await fenetre.getByRole("heading",{name:"Dernier billet"}).count(),0);
  await Promise.all([fenetre.waitForEvent("close"),fenetre.getByText("Fermer le message").click()]);
  await page.evaluate(() => {
    document.addEventListener("load", e => {
      const cadre=e.target;
      if(cadre.tagName === "IFRAME" && cadre.title === "Imprimer") {
        cadre.contentWindow.print = () => { document.documentElement.dataset.impression = cadre.contentDocument.body.textContent; };
      }
    },true);
  });
  await menu.click();
  await carte.getByRole("button",{name:"Imprimer"}).click();
  await page.waitForFunction(()=>document.documentElement.dataset.impression?.includes("Premier billet"));
  assert.doesNotMatch(await page.locator("html").getAttribute("data-impression"),/Dernier billet|Sélectionner la page/);
  await menu.click();
  await carte.getByRole("button",{name:"Transférer en pièce jointe"}).click();
  await page.getByText("message.eml",{exact:true}).waitFor();
  await attendreDepot(page, new URL(page.url()).pathname.split("/").at(-1));
  const copie = JSON.parse(imap(adresse,"Brouillons"));
  assert.deepEqual(copie,{objet:"Premier billet",type:"message/rfc822"});
  const apres = JSON.parse(imap(adresse,"INBOX"));
  console.log(JSON.stringify({principales,decalage,ouverts,originaux:Number(empreinte===avant.empreinte),copies:Number(copie.objet==="Premier billet"),marques:Number(apres.lu)}));
} finally { await navigateur.close(); }
