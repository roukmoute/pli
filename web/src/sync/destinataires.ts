import type { Contact } from "./adresses";
import type { ChampAdresses, Destinataires } from "./brouillons-api";

/**
 * Place dans un champ, à partir du rang donné, les destinataires saisis que la lettre
 * n’a pas encore. Rend aussi ceux qu’elle avait déjà, dans ce champ ou dans un autre.
 */
export function inserer(
  destinataires: Destinataires,
  champ: ChampAdresses,
  rang: number,
  saisie: Contact[],
) {
  const presentes = new Set(
    Object.values(destinataires)
      .flat()
      .map((contact) => contact.address.toLowerCase()),
  );
  const nouveaux: Contact[] = [];
  const doublons: Contact[] = [];
  for (const contact of saisie) {
    const adresse = contact.address.toLowerCase();
    (presentes.has(adresse) ? doublons : nouveaux).push(contact);
    presentes.add(adresse);
  }
  const liste = destinataires[champ];
  return {
    destinataires: {
      ...destinataires,
      [champ]: [...liste.slice(0, rang), ...nouveaux, ...liste.slice(rang)],
    },
    doublons,
  };
}

/** Retire d’un champ le destinataire du rang donné. */
export function retirer(
  destinataires: Destinataires,
  champ: ChampAdresses,
  rang: number,
): Destinataires {
  return {
    ...destinataires,
    [champ]: destinataires[champ].filter((_, autre) => autre !== rang),
  };
}
