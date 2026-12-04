import type { Brouillon, Contenu, ResumeBrouillon } from "./brouillons-api";
import type { CacheDisque } from "./cache";

/** Un onglet écrit sa propre copie. Le numéro de version désigne le texte serveur dont il est parti. */
export interface Transmission {
  revision: string;
  id: string;
  version: number;
  contenu: Contenu;
}
export interface Saisie {
  transmission?: Transmission;
  id: string;
  copie: string;
  revision: string;
  contenu: Contenu;
  base?: Brouillon;
  modifie: number;
}

export function brouillonsLocaux(disque: CacheDisque) {
  const attentes = () =>
    disque
      .toutes<Saisie>("brouillon")
      .map(([, s]) => s)
      .sort((a, b) => a.modifie - b.modifie);
  // Seul l'identifiant va dans l'historique de l'onglet. Le texte reste en IndexedDB.
  const cle = (id: string) => `pli.redaction.${disque.espaceCommandes}.${id}`;
  function choisir(id: string) {
    const copies = attentes().filter((s) => s.id === id);
    let copie: string | null = null;
    try {
      copie = sessionStorage.getItem(cle(id));
    } catch {
      /* Le dernier texte reste accessible si le stockage de l’onglet est fermé. */
    }
    return copies.find((s) => s.copie === copie) ?? copies.at(-1);
  }
  function sauver(s: Saisie) {
    try {
      sessionStorage.setItem(cle(s.id), s.copie);
    } catch {
      /* IndexedDB reste utilisable. */
    }
    return disque.ecrire("brouillon", s.copie, s);
  }
  function reunir(serveur: ResumeBrouillon[]) {
    const resumes = new Map(serveur.map((b) => [b.id, b]));
    for (const s of attentes()) {
      resumes.set(s.id, {
        id: s.id,
        version: s.base?.version ?? 0,
        depot: "en_attente",
        conflit_de: s.base?.conflit_de,
        objet: s.contenu.objet,
        destinataires: s.contenu.destinataires,
        extrait: s.contenu.texte.slice(0, 140),
        modifie: s.modifie,
      });
    }
    return [...resumes.values()].sort((a, b) => b.modifie - a.modifie);
  }
  return {
    autorise: disque.autorise,
    relever: () => disque.releverBrouillons().catch(() => {}),
    choisir,
    sauver,
    reunir,
    attentes,
    lire: (id: string) => disque.prendre<Brouillon>("redaction", id)?.valeur,
    memoriser: (b: Brouillon) => disque.ecrire("redaction", b.id, b),
    retirer: (id: string) => disque.retirer("redaction", id),
    acquitter: (s: Saisie) => disque.acquitterBrouillon(s.copie, s.revision),
    relire: (copie: string) =>
      disque.relireBrouillon<Saisie>(copie).catch(() => undefined),
  };
}
export type BrouillonsLocaux = ReturnType<typeof brouillonsLocaux>;
