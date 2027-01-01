import { langue } from "../../i18n";
import type { Sujet } from "../../sync/bienvenue";

type Conseils = Record<Exclude<Sujet, "bienvenue">, [string, string, string]>;
const fr = {
  bonjour: "Bonjour et bienvenue !",
  debut: "Vous venez de connecter",
  adresse: "à Pli. Vous gardez votre adresse et votre messagerie habituelles.",
  nouveaux:
    "La première fois qu’une personne vous écrit, choisissez si vous souhaitez recevoir ses messages. Le bouton que vous venez d’essayer apparaît en haut de la Réception.",
  sections:
    "Les fils non lus restent en haut. Après lecture, retrouvez-les dans « Déjà vus », en commençant par le dernier que vous avez ouvert.",
  actions: "Agir sur plusieurs fils",
  selection:
    "Dans la Réception ou dans les résultats d’une recherche, cochez les avatars pour faire apparaître la barre d’actions. Chaque action porte sur les fils entiers.",
  suivi:
    "Une réponse à envoyer ? « Répondre plus tard » place le fil en bas de la Réception. Un billet à retrouver ? « Mettre de côté » le garde à portée de main. Une fois lu, le fil reste dans « Déjà vus ». Vous n’avez rien à ranger.",
  tri: "Envoyez les newsletters dans le Flux et réservez les Justificatifs aux factures, aux billets et aux confirmations.",
  suite:
    "Retournez en Réception pour lire nos autres conseils. Vous pouvez retirer chaque lettre une fois que vous avez fait le tour.",
  astuce: "Astuce",
  fin: "Le bouton en haut à gauche vous ramène à la page précédente.",
  conseils: {
    boites: [
      "Ouvrez votre compte avec l’avatar en haut à droite. Choisissez « Ajouter une boîte » pour réunir vos adresses personnelles et professionnelles.",
      "Donnez à chacune un nom court et une couleur. Dans la Réception commune, le repère à côté du fil indique quelle boîte l’a reçu. Avant d’envoyer, vérifiez l’adresse d’expédition.",
      "Ouvrir mon compte",
    ],
    navigation: [
      "Ouvrez le menu Pli en haut de la page pour passer d’un dossier à un autre ou retrouver vos brouillons. La loupe lance une recherche.",
      "Quelques mots suffisent pour commencer. Affinez ensuite par expéditeur, période ou nom de pièce jointe. Si le document est tout ce qui vous intéresse, ouvrez directement Fichiers.",
      "Parcourir les fichiers",
    ],
    tri: [
      "Quand un expéditeur se présente, « Oui » l’envoie en Réception. La flèche propose le Flux pour les lectures et les Justificatifs pour les confirmations.",
      "Vous pouvez changer de destination depuis l’historique du tri. La décision vaut pour cette adresse dans cette boîte. Pour déplacer un seul fil, utilisez ses actions.",
      "Découvrir les trois destinations",
    ],
    suivi: [
      "Un message mérite une réponse, mais vous êtes pressé ? Choisissez « Répondre plus tard ». Le fil quitte la liste principale et rejoint la pile en bas de la Réception.",
      "Ouvrez la pile pour répondre à votre rythme. Pour retrouver rapidement un billet ou une réservation sans prévoir de réponse, choisissez « Mettre de côté ».",
      "Voir les réponses en attente",
    ],
    correspondants: [
      "Pour retrouver vos échanges, ouvrez un mail et cliquez sur le nom de son expéditeur. Sa fiche rassemble vos conversations.",
      "Vous pouvez aussi y choisir où arrivent ses prochains messages. Pour revoir les décisions prises pour plusieurs personnes, ouvrez l’historique du tri.",
      "Voir l’historique du tri",
    ],
  } satisfies Conseils,
};

const en: typeof fr = {
  bonjour: "Hello and welcome!",
  debut: "You’ve connected",
  adresse: "to Pli. Your address and mail provider stay the same.",
  nouveaux:
    "When someone emails you for the first time, decide whether to let them in. Look for the button you just tried at the top of your inbox.",
  sections:
    "Unread threads stay at the top. Find the ones you’ve read under Previously Seen, starting with the last one you opened.",
  actions: "Act on several threads",
  selection:
    "In your inbox or search results, select avatars to bring up the action bar. Actions apply to entire threads.",
  suivi:
    "Need to reply? Reply Later puts the thread at the bottom of your Inbox. To keep a ticket handy, choose Set Aside. Once read, the thread stays in Previously Seen. No filing needed.",
  tri: "Send newsletters to the Feed and keep bills, tickets and order confirmations in the Paper Trail.",
  suite:
    "Go back to your inbox for more tips. You can dismiss each letter when you’re done with it.",
  astuce: "Tip",
  fin: "The button at the top left takes you back to the previous page.",
  conseils: {
    boites: [
      "Open your account with the avatar at the top right. Choose Add mailbox to bring your personal and work addresses together.",
      "Give each a short name and a color. The badge beside a thread in your combined inbox shows which mailbox received it. Check the sending address before sending.",
      "Open my account",
    ],
    navigation: [
      "Use the Pli menu at the top of the page to switch folders or find drafts. Use the magnifying glass to search.",
      "Start with a few words, then refine by sender, date or attachment name. If all you need is a document, go straight to Files.",
      "Browse files",
    ],
    tri: [
      "When a new sender appears, Yes sends them to your inbox. The arrow offers the Feed for reading and the Paper Trail for receipts.",
      "Change your mind in screening history. The decision applies to this sender in this mailbox. Use thread actions to move just one conversation.",
      "Explore the three destinations",
    ],
    suivi: [
      "Want to reply to a message, but short on time? Choose Reply Later. The thread leaves the main list for the stack at the bottom of the inbox.",
      "Open the stack to reply at your own pace. For quick access to tickets or reservations that don’t need a reply, choose Set Aside.",
      "See pending replies",
    ],
    correspondants: [
      "To find past exchanges, open a message and click the sender’s name. Their profile brings your conversations together.",
      "Choose where their next messages arrive. To review decisions about several senders, open screening history.",
      "See screening history",
    ],
  },
};
export const texte = () => (langue() === "fr" ? fr : en);
