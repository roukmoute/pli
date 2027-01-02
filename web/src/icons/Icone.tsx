const traces = {
  aide: "M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0ZM9.3 9.2a2.8 2.8 0 1 1 4.3 2.35C12.45 12.26 12 12.7 12 14M12 17h.01",
  lien: "M9 15l6-6M10 6l2-2a5.65 5.65 0 0 1 8 8l-3 3a5.6 5.6 0 0 1-3 1.55M14 18l-2 2a5.65 5.65 0 0 1-8-8l3-3a5.6 5.6 0 0 1 3-1.55",
  reception: "M3 13l3-8h12l3 8v6H3Zm0 0h5l2 3h4l2-3h5",
  flux: "M4 18c1.1 0 2 .9 2 2M4 12c4.4 0 8 3.6 8 8M4 5c8.3 0 15 6.7 15 15",
  justificatifs: "M6 3h12v18l-3-2-3 2-3-2-3 2Zm3 5h6m-6 4h6",
  reponseDifferee:
    "M20.5 21c-1.6-5.8-6-9.5-12-9.5V8L2 13.5 8.5 19v-3.5c5.8 0 9 2 12 5.5ZM22 6a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM18 4v2l1.5 1",
  plusTard: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Zm-9-5v5l4 2",
  deCote: "M6 4h12v17l-6-4-6 4Z",
  epingle:
    "m14 3 7 7-2 2-1.6-.4-4.1 4.1.4 3L5.3 10.3l3 .4 4.1-4.1L12 5ZM9.5 14.5 3 21",
  bulles:
    "M15 9a6 6 0 1 1-12 0 6 6 0 0 1 12 0ZM6.5 9A2.5 2.5 0 0 1 9 6.5M21 17a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM21 6a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0Z",
  workflow: "M3 4h4v11H3Z M10 4h4v6h-4Z M17 4h4v16h-4Z",
  ciseaux:
    "M9 6.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0ZM9 17.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0ZM8.5 8.5 22 18M8.5 15.5 22 6",
  fichiers:
    "M6 3h15v15H6ZM3 7v14h14M6 15l4-4 3 3 3-4 5 5M12 7.5a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z",
  lu: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z",
  nonLu: "M3 5h18v14H3Zm0 1 9 7 9-7",
  fermer: "m6 6 12 12M18 6 6 18",
  inviter:
    "M15 20v-1a6 6 0 0 0-12 0v1M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM19 8v6m-3-3h6",
  deconnexion: "M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5m5-13 5 5-5 5M9 12h11",
  oui: "M3 11h2c2 0 3-1 4-2.5l2.2-3.1c.6-.9.4-1.6.4-2.4a1 1 0 0 1 1.1-1 3.2 3.2 0 0 1 2.8 3.6L15 9h4.2a2 2 0 0 1 2 2.5l-1.6 6.7a3 3 0 0 1-3 2.3H13C9 20.5 8 19 5 19H3",
  non: "M21 13h-2c-2 0-3 1-4 2.5l-2.2 3.1c-.6.9-.4 1.6-.4 2.4a1 1 0 0 1-1.1 1 3.2 3.2 0 0 1-2.8-3.6L9 15H4.8a2 2 0 0 1-2-2.5l1.6-6.7a3 3 0 0 1 3-2.3H11C15 3.5 16 5 19 5h2",
  cle: "M11 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm-1 3 11 11m-5-5 2-2m1 5 2-2",
  coche: "m5 12.5 4.5 4.5L19 7",
  chevron: "m6 9 6 6 6-6",
  remonter: "M12 20V5m-6 6 6-6 6 6",
  miseEnForme: "M6 17 12 4l6 13M8.4 12h7.2M5 21h14",
  menu: "M3 6h18M3 12h14M3 18h18",
  clavier:
    "M3.5 5h17A1.5 1.5 0 0 1 22 6.5v11a1.5 1.5 0 0 1-1.5 1.5h-17A1.5 1.5 0 0 1 2 17.5v-11A1.5 1.5 0 0 1 3.5 5ZM6 9h.1M10 9h.1M14 9h.1M18 9h.1M6 12h.1M10 12h.1M14 12h.1M18 12h.1M9 15h6",
  ajouter: "M5 12h14M12 5v14",
  retirer: "M5 12h14",
  citation: "M4 6h6v6c0 3-2 5-5 6l2-6H4ZM14 6h6v6c0 3-2 5-5 6l2-6h-3Z",
  cloche: "M5 10a7 7 0 0 1 14 0v4l2 3H3l2-3Zm5 10q2 3 4 0",
  silence: "M3 3l18 18M5 6q-1 2-1 7l-2 4h15m2-4v-3a7 7 0 0 0-10-7m1 17q2 3 4 0",
  etiquette: "M3 3h8l10 10-8 8L3 11ZM8 7a1 1 0 1 0 0.1 0",
  note: "M12 3C6.5 3 2 6.6 2 11c0 2.2 1.1 4.2 3 5.7L4 21l5.5-2.2 2.5.2c5.5 0 10-3.6 10-8s-4.5-8-10-8ZM8 9h8m-8 4h5",
  personne: "M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21a8 7 0 0 1 16 0",
  calendrier: "M4 5h16v16H4ZM8 3v4M16 3v4M4 10h16",
  recherche: "M16.5 10a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0ZM15 15l6 6",
  ecrire: "M4 16l-1 5 5-1L20 8l-4-4ZM13.5 6.5l4 4",
  brouillon: "M6 3h8l4 4v14H6ZM14 3v4h4M9 12h6M9 16h4",
  etoile:
    "m12 2.8 2.8 5.8 6.4.9-4.6 4.5 1.1 6.4-5.7-3-5.7 3 1.1-6.4-4.6-4.5 6.4-.9Z",
  pieceJointe:
    "m8 13 6.5-6.5a2.1 2.1 0 0 1 3 3L10 17a4.2 4.2 0 0 1-6-6l7-7a5.7 5.7 0 0 1 8 8l-7.5 7.5",
  repondre: "m9 4-6 6 6 6M3.5 10H12c5 0 8 3 9 8",
  transferer: "m15 4 6 6-6 6M20.5 10H12c-5 0-8 3-9 8",
  envoi: "M21 3 3 10.5l7 2.5 2.5 7.5Zm-11 10L21 3",
  imprimer: "M6 9V3h12v6M6 17H3V9h18v8h-3M6 14h12v7H6ZM17 11.5h1",
  telecharger: "M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5",
  separer: "M14 4h6v6m0-6L10 14M10 5H4v15h15v-6",
  indesirables: "M8 3h8l5 5v8l-5 5H8l-5-5V8ZM12 7v6m0 3v.2",
  archive: "M3 4h18v5H3ZM5 9v11h14V9M9 12h6",
  corbeille: "M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7",
  dossier: "M3 7V5h6l2 3h10v11H3Z",
  copier: "M8 8h13v13H8ZM4 16H3V3h13v1",
  plus: "M5 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2Zm7 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2Zm7 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z",
  reglages: "M4 6h9m4 0h3M4 12h3m4 0h9M4 18h11m4 0h1M15 4v4M9 10v4M17 16v4",
  regles: "M3 5h18l-7 8v6l-4 2v-8Z",
  absence:
    "m21 3-1.6-.1c-.7 0-1.3.3-1.8.8L13 8.3 4 6 2 8l7.2 4.1-4.1 4.6-2.7-.4L1 17.7l3.6 1.7L6.3 23l1.4-1.4-.4-2.7 4.6-4.1L16 22l2-2-2.3-9 4.6-4.6c.5-.5.8-1.1.8-1.8L21 3Z",
  historique: "M3 12a9 9 0 1 0 3-6.7M3 4v5h5M12 7v5l3 2",
  recyclage:
    "M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3M18 3v4h-4M6 21v-4h4",
} as const;

export type NomIcone = keyof typeof traces;

export function Icone(props: { nom: NomIcone; libelle: string }) {
  const nomAccessible = () => {
    const libelle = props.libelle.trim();
    if (!libelle) throw new Error("Une icône exige un nom accessible.");
    return libelle;
  };
  return (
    <svg
      role="img"
      aria-label={nomAccessible()}
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.75"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <title>{props.libelle}</title>
      <path d={traces[props.nom]} />
    </svg>
  );
}
