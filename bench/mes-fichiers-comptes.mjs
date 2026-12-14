// Sonde d’acceptation de la carte « Gérer « Mes fichiers » et leur quota » : une boîte importe
// un fichier ; une autre boîte ne peut ni le lire, ni le renommer, ni le supprimer, et le
// fichier reste intact.
import { banc, empreinte, entrer, lire } from "./mes-fichiers-commun.mjs";
import { ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const proprietaire = banc("boite");
const autre = banc("boite");
const OCTETS = Buffer.from("Liste des fournisseurs, confidentielle.");
const api = (route) => new URL(`/api/v1${route}`, base).href;

const navigateur = await ouvrirNavigateur();
try {
  const page = await entrer(navigateur, base, proprietaire.adresse);
  const importe = await page.request.post(api("/files"), {
    headers: { "X-Pli-Nom": encodeURIComponent("fournisseurs.txt"), "Content-Type": "text/plain" },
    data: OCTETS,
  });
  if (importe.status() !== 201) throw new Error(await importe.text());
  const { id } = await importe.json();

  const intrus = await entrer(navigateur, base, autre.adresse);
  const essais = [
    intrus.request.get(api(`/files/${id}/content`)),
    intrus.request.patch(api(`/files/${id}`), { data: { nom: "pris.txt" } }),
    intrus.request.delete(api(`/files/${id}`)),
  ];
  const refus = (await Promise.all(essais)).filter((r) => r.status() === 404).length;
  const visibles = (await lire(intrus, base)).entrees.length;

  const garde = (await lire(page, base)).entrees.find((e) => e.id === id);
  const contenu = await (await page.request.get(api(`/files/${id}/content`))).body();
  const intact = Number(
    visibles === 0 && garde?.nom === "fournisseurs.txt" && empreinte(contenu) === empreinte(OCTETS),
  );
  console.log(JSON.stringify({ refus, intact }));
} finally {
  await navigateur.close();
}
