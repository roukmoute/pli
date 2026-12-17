// Sonde d’acceptation de la carte « Joindre un fichier d’un service connecté » : une boîte lie
// son kDrive ; une autre boîte ne le voit pas et ne peut ni le parcourir ni en joindre un
// fichier. L’administration désactive ensuite kDrive : la rédaction ne le propose plus, et
// le chargement initial ne le lit pas.
import { administration } from "./administration.mjs";
import { banc, base, entrer, lier } from "./kdrive-commun.mjs";
import { ouvrirNavigateur } from "./navigateur.mjs";
import { gestes } from "./redaction-commune.mjs";

const alice = banc("boite");
const bob = banc("boite");
const api = (route) => new URL(`/api/v1${route}`, base).href;

const navigateur = await ouvrirNavigateur();
try {
  const page = await entrer(navigateur, alice.adresse);
  await lier(page, alice.adresse);

  const autre = await entrer(navigateur, bob.adresse);
  const vu = await (await autre.request.get(api("/kdrive"))).json();
  const aucun = Number(vu.active === true && vu.liaison === null);
  const parcours = await autre.request.get(api("/kdrive/files?dossier=2"));
  const jointure = await autre.request.post(
    api("/drafts/00000000-0000-4000-8000-0000000000c1/attachments/kdrive"),
    { data: { piece: "00000000-0000-4000-8000-0000000000c2", fichier: 5 } },
  );
  const refus = [parcours, jointure].filter((r) => r.status() === 409).length;

  const admin = administration(page, base);
  await admin.ecrire("PUT", "/integrations", { kdrive: false });
  // Une page neuve : le chargement initial ne demande rien à kDrive.
  const neuve = await page.context().newPage();
  const lectures = [];
  neuve.on("request", (requete) => {
    if (new URL(requete.url()).pathname.startsWith("/api/v1/kdrive")) lectures.push(requete.url());
  });
  await neuve.goto(new URL("/reception", base).href);
  await neuve.getByRole("heading", { name: "Réception", exact: true }).waitFor();
  const silence = Number(lectures.length === 0);
  // La rédaction lit kDrive une fois ouverte : sa commande manque une fois la réponse lue.
  const lu = neuve.waitForResponse((r) => r.url().endsWith("/api/v1/kdrive"));
  const { ecrire } = gestes(neuve, alice.adresse);
  await ecrire(bob.adresse, "Sans kDrive");
  await neuve.getByRole("button", { name: "Plus d’options", exact: true }).click();
  await neuve.getByRole("button", { name: "Joindre depuis Mes fichiers", exact: true }).waitFor();
  await lu;
  const absent = Number(
    (await neuve.getByRole("button", { name: "Joindre depuis kDrive", exact: true }).count()) === 0,
  );
  console.log(JSON.stringify({ refus, aucun, absent, silence }));
} finally {
  await navigateur.close();
}
