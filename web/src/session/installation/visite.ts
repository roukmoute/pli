import { langue } from "../../i18n";

const fr = {
  pret: "Votre boîte est prête !",
  compte: "est connectée à Pli.",
  synchro: "La synchronisation du courrier a commencé.",
  actif: "Le tri des nouveaux expéditeurs est activé.",
  apres: "Et maintenant ?",
  invitation:
    "Choisissez qui arrive en Réception. Pour essayer le tri, commencez par une lettre de l’équipe Pli.",
  commencer: "C’est parti !",
  passer: "Passer la visite",
  bienvenue: "Bienvenue dans Pli ! Faisons un tour.",
  introduction:
    "La première fois qu’une personne vous écrit, vous retrouvez son message dans « Nouveaux expéditeurs ».",
  choix: "Vous décidez qui arrive en Réception.",
  ancien: "Votre ancien courrier reste à sa place.",
  suite: "Suivant",
  attente: "Une lettre vous attend",
  premiere:
    "Notre lettre de bienvenue attend votre accord avant d’apparaître en Réception.",
  ouvrir: "Ouvrez « Nouveaux expéditeurs » en haut à gauche.",
  essayer: "Essayez « Oui »",
  accord: "« Oui » laisse entrer les messages de cette personne.",
  refus:
    "« Non » les écarte de votre Réception. Vous pourrez changer d’avis dans l’historique du tri.",
  portee:
    "Ici, « Oui » ouvre la suite de la visite. « Non » la termine sans toucher à vos mails.",
  merci: "La voilà !",
  arrivee: "Vous nous avez dit oui. Notre lettre se trouve dans « Nouveaux ».",
  lire: "Ouvrez-la pour découvrir Pli.",
  conseils:
    "Après votre lecture, vous trouverez quelques conseils dans votre Réception.",
  erreur: "Connexion interrompue. Réessayez pour enregistrer votre choix.",
  terminer: "Aller à ma boîte",
};
const en: typeof fr = {
  pret: "Your inbox is ready!",
  compte: "is connected to Pli.",
  synchro: "Your mail has started syncing.",
  actif: "Screening is on for new senders.",
  apres: "What happens next?",
  invitation:
    "Discover how to choose who gets through. You’ll get to try it out with a welcome message from the Pli team.",
  commencer: "Let’s go!",
  passer: "Skip the tour",
  bienvenue: "Welcome to Pli! Let’s take a quick tour.",
  introduction:
    "When someone writes to you for the first time, their message waits at the door.",
  choix: "You decide who reaches your inbox.",
  ancien: "Messages already in your mailbox stay where they are.",
  suite: "Next",
  attente: "You have mail",
  premiere:
    "Can’t see our welcome letter yet? That’s because we’re waiting for your permission.",
  ouvrir: "Open the new senders button at the top left.",
  essayer: "Try saying “Yes”",
  accord: "“Yes” lets this sender’s messages through.",
  refus:
    "“No” keeps them out of your inbox. You can change your mind later in screening history.",
  portee:
    "Here, “Yes” continues the tour. “No” ends it without touching your mail.",
  merci: "There it is!",
  arrivee: "You let us in. Our letter has landed at the top of your inbox.",
  lire: "Open it to get started with Pli.",
  conseils: "After you read it, you’ll find a few more tips in your inbox.",
  erreur: "Connection lost. Please try again to save your choice.",
  terminer: "Go to my inbox",
};
export const texte = () => (langue() === "fr" ? fr : en);
