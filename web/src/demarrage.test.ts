import { afterEach, expect, it, vi } from "vitest";
import source from "../public/demarrage.js?raw";

const CLE = "pli.relances";

/** Une fenêtre factice autour du document de jsdom, où le script s’installe. */
function installer(options: { chargement?: boolean; memoire?: boolean } = {}) {
  const ecoutes = new Map<string, (evenement: Event) => void>();
  const differees: (() => void)[] = [];
  const reload = vi.fn();
  const memoire = new Map<string, string>();
  const sessionStorage = {
    getItem: (cle: string) => memoire.get(cle) ?? null,
    setItem: (cle: string, valeur: string) => {
      if (options.memoire === false) throw new DOMException("Plein");
      memoire.set(cle, valeur);
    },
    removeItem: (cle: string) => memoire.delete(cle),
  };
  const fenetre = {
    document: {
      readyState: options.chargement ? "loading" : "complete",
      getElementById: (id: string) => document.getElementById(id),
      createElement: (nom: string) => document.createElement(nom),
      addEventListener: (type: string, ecoute: () => void) =>
        document.addEventListener(type, ecoute),
    },
    sessionStorage,
    localStorage,
    location: { reload },
    setTimeout: (suite: () => void, delai: number) => {
      expect(delai).toBe(300);
      differees.push(suite);
    },
    addEventListener: (
      type: string,
      ecoute: (evenement: Event) => void,
      capture?: boolean,
    ) => {
      // Les échecs de chargement ne remontent pas : seule la capture les entend.
      if (type === "error") expect(capture).toBe(true);
      ecoutes.set(type, ecoute);
    },
  };
  new Function("window", source)(fenetre);
  const echec = (cible: Element) => {
    const evenement = new Event("error");
    Object.defineProperty(evenement, "target", { value: cible });
    ecoutes.get("error")?.(evenement);
  };
  const module = () =>
    Object.assign(document.createElement("script"), { type: "module" });
  const prechargement = () =>
    Object.assign(document.createElement("link"), { rel: "modulepreload" });
  const vite = () => {
    const evenement = new Event("vite:preloadError", { cancelable: true });
    ecoutes.get("vite:preloadError")?.(evenement);
    return evenement.defaultPrevented;
  };
  const executer = () => {
    for (const suite of differees.splice(0)) suite();
  };
  const relances = () => JSON.parse(memoire.get(CLE) ?? "null");
  return {
    echec,
    module,
    prechargement,
    vite,
    executer,
    reload,
    memoire,
    relances,
  };
}

afterEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
  vi.useRealTimers();
});

function racine() {
  document.body.innerHTML = '<div id="app"></div>';
  return document.getElementById("app") as HTMLElement;
}

it("relance la page une fois quand un module ou son préchargement ne se charge pas", () => {
  vi.useFakeTimers({ now: 100_000 });
  const page = installer();
  page.echec(page.prechargement());
  // Le préchargement puis le module échouent pour la même cause : une seule relance.
  page.echec(page.module());
  expect(page.reload).not.toHaveBeenCalled();
  page.executer();
  expect(page.reload).toHaveBeenCalledTimes(1);
  expect(page.relances()).toEqual([100_000]);
});

it("laisse les autres échecs de chargement à la page", () => {
  const page = installer();
  page.echec(document.createElement("img"));
  page.echec(document.createElement("script"));
  page.echec(
    Object.assign(document.createElement("link"), { rel: "stylesheet" }),
  );
  page.executer();
  expect(page.reload).not.toHaveBeenCalled();
  expect(page.relances()).toBe(null);
});

it("oublie les relances de plus de trente secondes et une mémoire illisible", () => {
  vi.useFakeTimers({ now: 100_000 });
  for (const ancienne of [
    JSON.stringify([60_000, 69_000, 70_000]),
    "{pas du json",
    JSON.stringify({ relances: 3 }),
  ]) {
    const page = installer();
    page.memoire.set(CLE, ancienne);
    page.echec(page.module());
    page.executer();
    expect(page.reload).toHaveBeenCalledTimes(1);
  }
  const page = installer();
  page.memoire.set(CLE, JSON.stringify([60_000, 70_001, 80_000]));
  page.echec(page.module());
  page.executer();
  expect(page.relances()).toEqual([70_001, 80_000, 100_000]);
});

it("après trois relances en trente secondes, dit que Pli n’a pas pu se charger", () => {
  vi.useFakeTimers({ now: 100_000 });
  const app = racine();
  const page = installer();
  page.memoire.set(CLE, JSON.stringify([71_000, 80_000, 90_000]));
  page.echec(page.module());
  page.executer();
  expect(page.reload).not.toHaveBeenCalled();
  expect(app.querySelector('[role="alert"]')?.textContent).toBe(
    "Pli n’a pas pu se charger. Vérifiez la connexion, puis rechargez la page.",
  );
  const bouton = app.querySelector("button") as HTMLButtonElement;
  expect(bouton.type).toBe("button");
  expect(bouton.textContent).toBe("Recharger");
  bouton.click();
  expect(page.memoire.has(CLE)).toBe(false);
  expect(page.reload).toHaveBeenCalledTimes(1);
});

it("le dit en anglais quand l’appareil a choisi l’anglais", () => {
  localStorage.setItem("pli.langue", "en");
  const app = racine();
  const page = installer({ memoire: false });
  page.echec(page.module());
  page.executer();
  // Sans mémoire de l’onglet, une relance pourrait boucler : la page le dit aussitôt.
  expect(page.reload).not.toHaveBeenCalled();
  expect(app.textContent).toBe(
    "Pli could not load. Check the connection, then reload the page.Reload",
  );
});

it("attend le corps de la page, et garde l’écran d’une application montée", () => {
  const app = racine();
  const page = installer({ chargement: true, memoire: false });
  page.echec(page.module());
  page.executer();
  expect(app.childNodes.length).toBe(0);
  document.dispatchEvent(new Event("DOMContentLoaded"));
  expect(app.querySelectorAll('[role="alert"]').length).toBe(1);
  // Montée, l’application garde son propre écran d’erreur.
  const montee = installer({ memoire: false });
  montee.echec(montee.module());
  montee.executer();
  expect(app.querySelectorAll('[role="alert"]').length).toBe(1);
  document.body.innerHTML = "";
  const sansRacine = installer({ memoire: false });
  sansRacine.echec(sansRacine.module());
  expect(() => sansRacine.executer()).not.toThrow();
});

it("laisse démarrée une application dont un préchargement échoue ensuite", () => {
  vi.useFakeTimers({ now: 100_000 });
  const app = racine();
  app.append(document.createElement("main"));
  const page = installer();
  page.echec(page.prechargement());
  page.executer();
  page.echec(page.module());
  page.executer();
  // Ni relance ni décompte : la connexion en cours, par exemple, n’est pas coupée.
  expect(page.reload).not.toHaveBeenCalled();
  expect(page.relances()).toBe(null);
  // Une racine restée vide, elle, est relancée.
  app.replaceChildren();
  page.echec(page.module());
  page.executer();
  expect(page.reload).toHaveBeenCalledTimes(1);
  expect(page.relances()).toEqual([100_000]);
});

it("relance un écran chargé à la demande, puis laisse l’erreur à l’application", () => {
  vi.useFakeTimers({ now: 100_000 });
  const page = installer();
  expect(page.vite()).toBe(true);
  expect(page.vite()).toBe(true);
  page.executer();
  expect(page.reload).toHaveBeenCalledTimes(1);
  const epuisee = installer();
  epuisee.memoire.set(CLE, JSON.stringify([90_000, 95_000, 99_000]));
  expect(epuisee.vite()).toBe(false);
  epuisee.executer();
  expect(epuisee.reload).not.toHaveBeenCalled();
});
