// Sonde d’acceptation de la carte « Personnaliser identité, signature et format de
// rédaction » : sans le réglage, Ctrl + Entrée laisse le message dans la rédaction. Une fois
// le texte seul et le raccourci choisis, un nouveau message s’écrit dans une zone de texte
// et Cmd + Entrée l’envoie, sans partie HTML.
import { setTimeout as pause } from "node:timers/promises";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";
import { banc, gestes, LETTRE_PARTIE, recues } from "./redaction-commune.mjs";

const base = process.argv[2];
const boite = banc("boite");
const correspondant = banc("boite");
const TEXTE = "Bonjour en texte seul.";

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  await connecter(page, base, boite, boite, true);
  const { bouton, corps, ecrire, saisir, reglages, enregistrerReglages, accepte } = gestes(
    page,
    boite,
  );
  let envois = 0;
  page.on("request", (requete) => {
    if (requete.method() === "POST" && requete.url().endsWith("/send")) envois++;
  });

  // Sans le réglage, Ctrl + Entrée laisse le message dans la rédaction.
  await ecrire(correspondant, "Pas encore envoyé");
  await saisir("Reste dans la rédaction.");
  await page.keyboard.press("Control+Enter");
  await pause(1500);
  const sans = Number(
    envois === 0 &&
      (await page.getByText(LETTRE_PARTIE).filter({ visible: true }).count()) === 0 &&
      (await bouton("Envoyer").isVisible()),
  );
  // Resté dans la rédaction, le message est gardé en brouillon.
  if (!envois) await bouton("Enregistrer").click();

  // Le texte seul et le raccourci d’envoi se règlent dans les Réglages.
  await reglages();
  await page.getByLabel("Texte seul, sans partie HTML", { exact: true }).check();
  await page.getByLabel("Envoyer avec Ctrl ou Cmd + Entrée", { exact: true }).check();
  await enregistrerReglages();

  // Un nouveau message s’écrit en texte, et Cmd + Entrée l’envoie.
  await ecrire(correspondant, "Écrit en texte");
  const zone = Number((await corps.evaluate((e) => e.tagName)) === "TEXTAREA");
  await saisir(TEXTE);
  await page.keyboard.press("Meta+Enter");
  await accepte();

  const lettres = await recues(correspondant, 1);
  // Le premier message n’est jamais parti : seul le second arrive.
  await pause(500);
  const toutes = JSON.parse(banc("recus", correspondant));
  const ecrite = lettres.find((l) => l.objet === "Écrit en texte");
  console.log(
    JSON.stringify({
      sans,
      zone,
      avec: Number(Boolean(ecrite) && envois === 1),
      recus: toutes.length,
      html: ecrite ? ecrite.parties_html : -1,
      texte: Number((ecrite?.texte ?? "").trim() === TEXTE),
    }),
  );
} finally {
  await navigateur.close();
}
