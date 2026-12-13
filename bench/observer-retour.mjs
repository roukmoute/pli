export async function observerRequetes(page) {
  await page.addInitScript(() => {
    const lire = window.fetch.bind(window);
    let enVol = 0;
    let derniere = performance.now();
    // Calme : aucune requête en vol, et aucune partie ni revenue depuis `duree` millisecondes.
    window.reseauCalme = (duree) => enVol === 0 && performance.now() - derniere >= duree;
    window.fetch = (...arguments_) => {
      window.requetesPendantLeRetour?.push(performance.now());
      enVol++;
      derniere = performance.now();
      return lire(...arguments_).finally(() => {
        enVol--;
        derniere = performance.now();
      });
    };
  });
}

// Attend que l’application ait fini ses échanges en cours, comme la relecture qui suit le
// chargement de la page ou le préchargement qui suit l’ouverture d’un fil. Le retour mesuré
// ensuite ne compte que ses propres requêtes. Suppose `observerRequetes` sur la page.
export async function attendreLeCalme(page, duree = 300) {
  await page.waitForFunction((d) => window.reseauCalme(d), duree, { timeout: 10_000 });
}

export async function retour(bouton) {
  return bouton.evaluate((element) => new Promise((resoudre, rejeter) => {
    const requetes = [];
    window.requetesPendantLeRetour = requetes;
    const clic = performance.now();
    element.click();
    function verifier() {
      const zone = document.querySelector("main")?.getBoundingClientRect();
      const visible = zone && Array.from(document.querySelectorAll("main [data-fil]")).some((el) => {
        const r = el.getBoundingClientRect();
        return r.height > 0 && r.bottom > zone.top && r.top < zone.bottom;
      });
      if (visible) {
        // À la frame suivante, le navigateur a eu l’occasion de peindre la première ligne.
        requestAnimationFrame((rendu) => {
          delete window.requetesPendantLeRetour;
          resoudre({
            clic, rendu_contenu: rendu, origine_utc: new Date(performance.timeOrigin).toISOString(),
            requetes_avant_rendu: requetes.filter((debut) => debut < rendu).length,
          });
        });
      } else if (performance.now() - clic > 2000) {
        delete window.requetesPendantLeRetour;
        rejeter(new Error("La liste ne présente aucune ligne visible."));
      } else {
        requestAnimationFrame(verifier);
      }
    }
    requestAnimationFrame(verifier);
  }));
}
