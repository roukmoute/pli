import { langue } from "../../i18n";
import type { Sujet } from "../../sync/bienvenue";

const fr = {
  bienvenue: [
    "Premiers pas dans Pli",
    "Bienvenue ! Prenez vos marques dans Pli.",
  ],
  boites: [
    "Plusieurs adresses, une seule Réception",
    "Ajoutez une boîte et donnez-lui une couleur pour la reconnaître.",
  ],
  navigation: [
    "Retrouver un message ou un fichier",
    "Le menu, la recherche et les raccourcis vous font gagner du temps.",
  ],
  tri: [
    "Réception, Flux ou Justificatifs ?",
    "Choisissez où retrouver les prochains messages d’un expéditeur.",
  ],
  suivi: [
    "Répondre plus tard et mettre de côté",
    "Libérez votre Réception sans perdre le fil.",
  ],
  correspondants: [
    "Tous vos échanges avec une personne",
    "Ouvrez sa fiche depuis un message pour retrouver vos conversations.",
  ],
} satisfies Record<Sujet, [string, string]>;

const en: typeof fr = {
  bienvenue: [
    "Getting started with Pli",
    "Welcome! Here are a few tips for getting to know your inbox.",
  ],
  boites: [
    "Several addresses, one inbox",
    "Add a mailbox and give it a color you’ll recognize.",
  ],
  navigation: [
    "Find a message or a file",
    "Save time with the menu, search and keyboard shortcuts.",
  ],
  tri: [
    "Inbox, Feed or Paper Trail?",
    "Choose where to receive future messages from each sender.",
  ],
  suivi: [
    "Reply later and set aside",
    "Make room in your inbox without losing track.",
  ],
  correspondants: [
    "All your conversations with someone",
    "Open their profile from a message to find your threads.",
  ],
};

export function entete(sujet: Sujet) {
  const [titre, extrait] = (langue() === "fr" ? fr : en)[sujet];
  return { titre, extrait };
}
