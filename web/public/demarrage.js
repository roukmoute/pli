// Relance Pli quand ses modules n’ont pas pu se charger. Chromium abandonne les requêtes en
// vol quand les interfaces réseau de la machine changent (net::ERR_NETWORK_CHANGED) : un
// module manquant laissait la page blanche, sans formulaire ni message. Script classique,
// chargé avant les modules pour entendre leurs échecs.
((fenetre) => {
  const CLE = "pli.relances";
  // Au plus trois relances en trente secondes : au-delà, la page le dit au lieu de boucler.
  const ESSAIS = 3;
  const FENETRE = 30000;
  const DELAI = 300;
  let prevue = false;

  const relances = (maintenant) => {
    try {
      const lues = JSON.parse(fenetre.sessionStorage.getItem(CLE) || "[]");
      return Array.isArray(lues)
        ? lues.filter((instant) => maintenant - instant < FENETRE)
        : [];
    } catch {
      return [];
    }
  };

  const anglais = () => {
    try {
      return fenetre.localStorage.getItem("pli.langue") === "en";
    } catch {
      return false;
    }
  };

  const afficher = () => {
    const racine = fenetre.document.getElementById("app");
    // Une application déjà montée garde son propre écran d’erreur.
    if (!racine || racine.childNodes.length) return;
    const en = anglais();
    const alerte = fenetre.document.createElement("p");
    alerte.setAttribute("role", "alert");
    alerte.textContent = en
      ? "Pli could not load. Check the connection, then reload the page."
      : "Pli n’a pas pu se charger. Vérifiez la connexion, puis rechargez la page.";
    const bouton = fenetre.document.createElement("button");
    bouton.type = "button";
    bouton.textContent = en ? "Reload" : "Recharger";
    bouton.addEventListener("click", () => {
      fenetre.sessionStorage.removeItem(CLE);
      fenetre.location.reload();
    });
    racine.append(alerte, bouton);
  };

  const signaler = () => {
    if (fenetre.document.readyState === "loading")
      fenetre.document.addEventListener("DOMContentLoaded", afficher);
    else afficher();
  };

  // L’application démarrée remplit sa racine : un module qui manque ensuite ne l’arrête pas.
  const demarree = () =>
    Boolean(fenetre.document.getElementById("app")?.childNodes.length);

  /**
   * Prévoit une relance, sauf après trop de relances récentes. Vrai si elle est prévue.
   * Au moment de relancer, `encore` peut y renoncer : la relance ne compte alors pas.
   */
  const relancer = (encore = () => true) => {
    if (prevue) return true;
    if (relances(Date.now()).length >= ESSAIS) {
      signaler();
      return false;
    }
    prevue = true;
    fenetre.setTimeout(() => {
      prevue = false;
      if (!encore()) return;
      const maintenant = Date.now();
      try {
        fenetre.sessionStorage.setItem(
          CLE,
          JSON.stringify([...relances(maintenant), maintenant]),
        );
      } catch {
        // Sans mémoire de l’onglet, une relance pourrait boucler.
        signaler();
        return;
      }
      fenetre.location.reload();
    }, DELAI);
    return true;
  };

  const estModule = (cible) =>
    Boolean(
      cible &&
        ((cible.tagName === "SCRIPT" && cible.type === "module") ||
          (cible.tagName === "LINK" && cible.rel === "modulepreload")),
    );

  // L’échec d’un module ou de son préchargement arrive à son élément, sans remonter :
  // l’écoute en capture l’entend depuis la fenêtre.
  fenetre.addEventListener(
    "error",
    (evenement) => {
      // Le préchargement d’un module peut échouer sans que l’application échoue : on ne
      // relance qu’une application qui n’a pas démarré.
      if (estModule(evenement.target)) relancer(() => !demarree());
    },
    true,
  );
  // Un écran chargé à la demande signale l’échec de ses modules par cet évènement de Vite.
  fenetre.addEventListener("vite:preloadError", (evenement) => {
    if (relancer()) evenement.preventDefault();
  });
})(window);
