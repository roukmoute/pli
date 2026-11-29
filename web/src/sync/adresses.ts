/** Destinataire d’une lettre : son adresse et le nom qui l’accompagne. */
export interface Contact {
  address: string;
  name: string | null;
}

// Même règle que le serveur, qui n’écrit dans la lettre que les adresses complètes.
const POSTALE =
  /^[^\s\p{Cc}()<>[\]:;@\\,"]+@[^\s\p{Cc}()<>[\]:;@\\,".]+(?:\.[^\s\p{Cc}()<>[\]:;@\\,".]+)+$/u;
// Un nom, entre guillemets ou non, puis son adresse entre chevrons. Sinon une adresse seule.
const ELEMENT = /((?:"(?:[^"\\]|\\.)*"|[^,;\n<"])*)<([^>]*)>|([^,;\n]+)/gu;

export function adresseValide(adresse: string) {
  return POSTALE.test(adresse);
}

/**
 * Lit une saisie ou un collage. Une virgule, un point-virgule ou un retour à la
 * ligne sépare deux destinataires, sauf dans un nom entre guillemets.
 */
export function lireAdresses(texte: string): Contact[] {
  return [...texte.matchAll(ELEMENT)].flatMap(
    ([, nom = "", entre, seule = entre]) => {
      const address = seule.trim();
      const name = nom.replace(/\\(.)|"/gu, "$1").trim();
      return address ? [{ address, name: name || null }] : [];
    },
  );
}

/** Écrit un destinataire comme on le saisit, pour le corriger. */
export function ecrireAdresse(contact: Contact) {
  if (!contact.name) return contact.address;
  return `"${contact.name.replace(/["\\]/gu, "\\$&")}" <${contact.address}>`;
}
