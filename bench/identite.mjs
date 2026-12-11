// Sonde d’acceptation de la carte « Personnaliser identité, signature et format de
// rédaction » : un brouillon commencé avant de changer le nom affiché et la signature garde
// son expéditeur et son texte, quand un nouveau message prend les nouveaux. Les deux
// lettres reçues portent chacune leur expéditeur, et seule la nouvelle porte la signature.
import { setTimeout as pause } from "node:timers/promises";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";
import { banc, gestes, recues } from "./redaction-commune.mjs";

const base = process.argv[2];
const boite = banc("boite");
const correspondant = banc("boite");
const NOM = "Alice Martin";
const SIGNATURE = ["Alice Martin", "Atelier de recette"];
// La signature, sous son séparateur, dans le texte d’un message HTML : à l’écran comme
// dans la lettre reçue, dont les lignes finissent par CRLF.
const SIGNEE = /--\s*\r?\nAlice Martin\r?\nAtelier de recette/;
// La même signature dans la partie HTML, quelle que soit la coupure de l’éditeur.
const SIGNEE_HTML = /<div>-- <br>[\s\S]*Alice Martin[\s\S]*Atelier de recette[\s\S]*<\/div>/;

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  await connecter(page, base, boite, boite, true);
  const { bouton, corps, ligneDe, ecrire, saisir, reglages, enregistrerReglages, accepte } =
    gestes(page, boite);

  // Un brouillon commencé avant tout réglage : sans nom affiché ni signature.
  await ecrire(correspondant, "Commencé avant le réglage");
  await saisir("Écrit avant.");
  await bouton("Enregistrer").click();
  await page.waitForURL(/\/ecrire\/[0-9a-f-]{36}$/);
  const brouillon = new URL(page.url()).pathname;
  const lecture = new URL(`/api/v1/drafts/${brouillon.split("/").pop()}`, base).href;
  for (let fin = Date.now() + 15000; ; ) {
    const reponse = await page.request.get(lecture);
    if (reponse.ok() && (await reponse.json()).texte.includes("Écrit avant.")) break;
    if (Date.now() > fin) throw new Error("Le brouillon n’a pas été enregistré.");
    await pause(100);
  }

  // Le nom affiché et la signature changent dans les Réglages.
  await reglages();
  await page.getByLabel("Nom affiché", { exact: true }).fill(NOM);
  await page.getByRole("textbox", { name: "Signature", exact: true }).click();
  await page.keyboard.type(SIGNATURE[0]);
  await page.keyboard.press("Enter");
  await page.keyboard.type(SIGNATURE[1]);
  await enregistrerReglages();

  // Un nouveau message s’ouvre avec le nouveau nom et la nouvelle signature.
  await ecrire(correspondant, "Signé du nouveau nom");
  const nouveau = Number(
    (await ligneDe()) === `De ${NOM} <${boite}>` && SIGNEE.test(await corps.innerText()),
  );
  await saisir("Bonjour avec le nouveau nom.");
  await bouton("Envoyer").click();
  await accepte();

  // Le brouillon commencé avant garde son expéditeur et son texte, sans la signature.
  await page.goto(new URL(brouillon, base).href);
  await corps.waitFor();
  const texte = await corps.innerText();
  const garde = Number(
    (await ligneDe()) === `De ${boite}` &&
      texte.trim() === "Écrit avant." &&
      !texte.includes(SIGNATURE[1]),
  );
  // Retouché après le réglage, il garde encore son expéditeur.
  await corps.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" Repris après.");
  await bouton("Envoyer").click();
  await accepte();

  const lettres = await recues(correspondant, 2);
  const signee = lettres.find((l) => l.objet === "Signé du nouveau nom");
  const avant = lettres.find((l) => l.objet === "Commencé avant le réglage");
  console.log(
    JSON.stringify({
      nouveau,
      garde,
      recus: lettres.length,
      nomme: Number(signee?.nom === NOM && signee.adresse === boite),
      signe: Number(
        SIGNEE.test(signee?.texte ?? "") && SIGNEE_HTML.test(signee?.html ?? ""),
      ),
      anonyme: Number(avant?.nom === "" && avant.adresse === boite),
      sans_signature: Number(
        Boolean(avant) &&
          !`${avant.texte}${avant.html ?? ""}`.includes(SIGNATURE[1]),
      ),
    }),
  );
} finally {
  await navigateur.close();
}
