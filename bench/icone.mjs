// Sonde d’acceptation de la carte « Afficher l’icône de Pli dans l’onglet du navigateur » :
// la page déclare ses icônes et son manifeste, le webmail sert chacun avec son type, et
// chaque taille du manifeste correspond aux dimensions de son PNG.
const base = process.argv[2];
const TYPES = {
  ico: "image/x-icon",
  svg: "image/svg+xml",
  png: "image/png",
  webmanifest: "application/manifest+json",
};
const lire = (chemin) => fetch(new URL(chemin, base));

const page = await (await lire("/reception")).text();
// Attributs de chaque balise link de la page.
const liens = [...page.matchAll(/<link\s([^>]*)>/g)].map(([, attributs]) =>
  Object.fromEntries(
    [...attributs.matchAll(/([a-z-]+)="([^"]*)"/g)].map(([, nom, valeur]) => [nom, valeur]),
  ),
);
const icones = liens.filter((lien) => ["icon", "apple-touch-icon"].includes(lien.rel));
const manifestes = liens.filter((lien) => lien.rel === "manifest");
let servis = 0;
for (const { href } of [...icones, ...manifestes]) {
  const reponse = await lire(href);
  if (reponse.ok && reponse.headers.get("content-type") === TYPES[href.split(".").pop()]) servis += 1;
}
let tailles = 0;
for (const { href } of manifestes) {
  for (const icone of (await (await lire(href)).json()).icons) {
    const octets = Buffer.from(await (await lire(icone.src)).arrayBuffer());
    // Largeur et hauteur du PNG, lues dans son en-tête IHDR.
    if (`${octets.readUInt32BE(16)}x${octets.readUInt32BE(20)}` === icone.sizes) tailles += 1;
  }
}
console.log(JSON.stringify({ icones: icones.length, manifestes: manifestes.length, servis, tailles }));
