// Sonde d’acceptation : le premier compte réclame la boîte du second par l’en-tête
// `X-Pli-Compte`, pour chaque sorte d’accès.
import { demander, deuxComptes } from "./isolation-commune.mjs";

const base = process.argv[2];
await deuxComptes(base, (a, b) => demander(a, b, base, { "X-Pli-Compte": String(b.id) }));
