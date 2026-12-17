import { createSignal, flush } from "solid-js";
import type { Selection } from "./selection";
import type { Tri } from "./tri";
import { type DestinationTri, type Expediteur, lireDecision } from "./tri-api";

/** Dernier classement demandé, et ce qu’il est advenu de son extension à l’expéditeur. */
export interface Classe {
  vers: DestinationTri;
  /** Fils classés, puis fils que le serveur a refusés. */
  classes: number;
  refuses: number;
  /**
   * Décision de l’unique expéditeur de ces fils, quand elle envoie ailleurs :
   * elle peut suivre ce classement pour ses prochains messages.
   */
  regle?: Expediteur;
  /** Ce qu’il est advenu de cette extension, une fois demandée. */
  suite?: "en_cours" | "enregistree" | "conflit" | "erreur";
}

/**
 * Classe des fils en Réception, dans le Flux ou dans les Justificatifs. Ce choix ne vaut
 * que pour eux : l’étendre aux prochains messages de l’expéditeur est un geste à part.
 */
export function creerClassement(
  selectionDe: (vue: string) => Pick<Selection, "partir">,
  tri: Pick<Tri, "accepterExpediteur" | "avis" | "fermerAvis">,
  lire = lireDecision,
) {
  const [dernier, publier] = createSignal<Classe>();
  // Seul le dernier geste garde la main sur l’annonce.
  let geste: object | undefined;

  /**
   * Classe ces fils dès le geste. `adresses` donne l’expéditeur de chacun : quand
   * il n’y en a qu’un et que sa décision envoie ailleurs, elle est proposée.
   */
  async function classer(
    vue: string,
    cibles: string[],
    vers: DestinationTri,
    adresses: (string | null)[],
  ) {
    const tour = {};
    geste = tour;
    publier(undefined);
    const refuses = await selectionDe(vue).partir(
      "changer_destination",
      cibles,
      undefined,
      vers,
    );
    if (tour !== geste) return;
    const classe: Classe = {
      vers,
      classes: cibles.length - refuses.length,
      refuses: refuses.length,
    };
    publier(classe);
    const [adresse, autre] = new Set(adresses);
    if (!adresse || autre !== undefined || !classe.classes) return;
    // L’offre est facultative : sans décision lisible, le classement reste ponctuel.
    const decision = await lire(adresse).catch(() => undefined);
    if (tour !== geste) return;
    if (decision?.etat !== "accepte" || decision.destination === vers) return;
    publier({
      ...classe,
      regle: { ...decision, apercus: [], messages: [], suivant: null },
    });
  }

  /** Choix explicite : les prochains messages de l’expéditeur suivront ce classement. */
  async function etendre() {
    const classe = dernier();
    // Une extension déjà demandée n’a plus rien à envoyer.
    if (!classe?.regle || classe.suite) return;
    const tour = geste;
    publier({ ...classe, suite: "en_cours" });
    flush();
    await tri.accepterExpediteur(classe.regle, classe.vers);
    flush();
    const avis = tri.avis();
    tri.fermerAvis();
    if (tour !== geste) return;
    publier({ ...classe, suite: avis?.type || "enregistree" });
  }

  /**
   * Choix explicite depuis le Flux : les prochains messages de l’expéditeur iront
   * ailleurs, sans classer la lettre. L’annonce suit l’enregistrement.
   */
  async function destiner(adresse: string, vers: DestinationTri) {
    const tour = {};
    geste = tour;
    publier(undefined);
    const decision = await lire(adresse).catch(() => undefined);
    if (tour !== geste || decision?.etat !== "accepte") return;
    publier({
      vers,
      classes: 0,
      refuses: 0,
      regle: { ...decision, apercus: [], messages: [], suivant: null },
    });
    flush();
    await etendre();
  }

  return {
    dernier,
    classer,
    etendre,
    destiner,
    /** Retire l’annonce du dernier classement. */
    fermer() {
      geste = undefined;
      publier(undefined);
    },
  };
}
export type Classement = ReturnType<typeof creerClassement>;
