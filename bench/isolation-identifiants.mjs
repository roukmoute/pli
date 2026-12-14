// Sonde d’acceptation : le premier compte demande, avec sa propre session, chaque ressource
// du second par son identifiant. Sa propre lettre, au même UID, montre que la demande est
// bien formée.
import { appels, demander, deuxComptes } from "./isolation-commune.mjs";

const base = process.argv[2];
await deuxComptes(base, async (a, b) => {
  const { url } = appels(a.page, base);
  const propre = await a.page.request.get(url(`/messages/${encodeURIComponent(a.lettre)}`));
  return { ...(await demander(a, b, base)), propre: propre.status() };
});
