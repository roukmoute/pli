import type { Brouillon, Contenu } from "./brouillons-api";
import type {
  BrouillonsLocaux,
  Saisie,
  Transmission,
} from "./brouillons-locaux";

/** Une écriture locale par tour de saisie, une tentative réseau après une pause. */
export function sauvegardeBrouillon(
  disque: BrouillonsLocaux | undefined,
  reprise: Saisie | undefined,
  enregistrer: () => Promise<boolean>,
  confirmee: (s: Saisie) => void,
) {
  let saisie = reprise;
  // Chaque document écrit sous sa propre clé, y compris un onglet dupliqué.
  const copie = crypto.randomUUID();
  let remplace = reprise;
  let transmission = reprise?.transmission;
  let minuterie: number | undefined;
  let ecriture: Promise<void> | undefined;
  let attente = 1000;
  function programmer(delai: number) {
    window.clearTimeout(minuterie);
    if (disque) minuterie = window.setTimeout(() => void enregistrer(), delai);
  }
  function persister() {
    const derniere = saisie;
    if (disque && derniere)
      return Promise.resolve(disque.sauver(derniere)).then(async (ok) => {
        if (!ok) return;
        if (remplace && remplace.copie !== derniere.copie) {
          const ancienne = remplace;
          remplace = undefined;
          await disque.acquitter(ancienne);
        }
        if (saisie === derniere) confirmee(derniere);
      });
  }
  function modifier(id: string, contenu: Contenu, base?: Brouillon) {
    if (!disque) return;
    saisie = {
      id,
      copie,
      revision: crypto.randomUUID(),
      contenu,
      base,
      transmission,
      modifie: Math.floor(Date.now() / 1000),
    };
    // La microtâche lance la transaction avant une navigation ou un rechargement.
    ecriture ??= Promise.resolve().then(() => {
      ecriture = undefined;
      return persister();
    });
    attente = 1000;
    programmer(650);
  }
  function effacer(s?: Saisie) {
    if (s && disque) return disque.acquitter(s);
  }
  async function terminer(s?: Saisie) {
    const ancienne = remplace;
    remplace = undefined;
    await effacer(s);
    if (ancienne && ancienne !== s) await effacer(ancienne);
  }
  return {
    modifier,
    courante: () => saisie,
    async preparer(s: Saisie): Promise<Transmission> {
      transmission ??= {
        id: s.id,
        version: s.base?.version ?? 0,
        revision: s.revision,
        contenu: s.contenu,
      };
      const tentative = transmission;
      if (!s.transmission) {
        s.transmission = tentative;
        await persister();
      }
      return tentative;
    },
    async accepter(s: Saisie | undefined, recu: Brouillon, suite?: Contenu) {
      transmission = undefined;
      const memorisee = disque?.memoriser(recu);
      if (saisie === s) saisie = undefined;
      if (suite && disque) {
        // La réponse ne confirme que la tentative précédente. Garder l’ancienne
        // copie jusqu’à l’écriture durable de la saisie qui lui a succédé.
        remplace ??= s;
        modifier(recu.id, suite, recu);
        await ecriture;
      } else await terminer(s);
      await memorisee;
    },
    annuler() {
      window.clearTimeout(minuterie);
      const s = saisie;
      saisie = undefined;
      return terminer(s);
    },
    arreter: () => window.clearTimeout(minuterie),
    reessayer() {
      programmer(attente);
      attente = Math.min(attente * 2, 30000);
    },
  };
}
