//! Parcours rejoués par une sonde Node, et mesures qu’elles rendent : des données
//! seulement. L’étape qui les lit et vérifie les mesures vit dans `departs.rs`.

pub(super) const DEPLACEMENT_SELECTION: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../bench/deplacement-selection.mjs"
);
const CORBEILLE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/corbeille.mjs");
const RANGEMENT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/rangement.mjs");
const DOSSIERS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/dossiers.mjs");
const INDESIRABLES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/indesirables.mjs");
const FLUX: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/flux.mjs");
const CLASSEMENT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/classement.mjs");
const BROUILLONS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/brouillons.mjs");
const REPONSES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/reponses.mjs");
const AGRANDIR: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../bench/agrandir-reponse.mjs"
);
const PIECES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/pieces.mjs");
const RECUES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/pieces-recues.mjs");
pub(super) const ENVOI: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/envoi.mjs");
const RECONSTRUCTION: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../bench/reconstruction.mjs"
);
const PRECHARGEMENT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/prechargement.mjs");
const INCERTAIN: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../bench/envoi-incertain.mjs"
);
pub(super) const BOITE: &str =
    "une boîte dont la messagerie laisse une lettre sur place au premier déplacement est rattachée";
pub(super) const GESTE: &str =
    "je déplace deux fils sélectionnés après avoir consulté le premier dans le navigateur";
const VIDAGE: &str = "je supprime, restaure puis vide la corbeille dans le navigateur";
// Chaque parcours du navigateur et sa sonde.
const PILES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/piles.mjs");
const PROGRAMMATION: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../bench/programmer-un-envoi.mjs"
);
// Parcours repris après le redémarrage du webmail, sur la boîte jetable de leur première
// partie : la sonde reçoit son numéro après --reprendre.
pub(super) const REPRISES: &[(&str, &str)] = &[
    (
        "je retrouve les piles après le redémarrage du webmail",
        PILES,
    ),
    ("le webmail redémarre avant l’échéance", PROGRAMMATION),
];
pub(super) const PARCOURS: &[(&str, &str)] = &[
    (
        "j’ouvre la fiche de l’expéditrice, lui donne un nom et classe ses mails dans le Flux",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/correspondant.mjs"),
    ),
    (
        "je mets la réponse du milieu d’un fil dans la Corbeille et la restaure depuis le navigateur",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/supprimer-message.mjs"
        ),
    ),
    (
        "je charge trois pages communes puis marque un seul fil comme lu depuis une autre connexion",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/pages-unifiees.mjs"
        ),
    ),
    (
        "je réponds et marque comme lu depuis la réception commune puis accepte un expéditeur sur une seule adresse",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/reception-unifiee.mjs"
        ),
    ),
    (
        "je rattache deux boîtes et je passe de la première à la seconde dans le navigateur",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/comptes.mjs"),
    ),
    (
        "je réponds avec une pièce jointe et une copie cachée en cliquant deux fois sur Envoyer",
        ENVOI,
    ),
    (
        "je recharge ma rédaction, écris hors ligne, la réduis et la modifie dans deux onglets",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/reprendre-brouillon.mjs"
        ),
    ),
    (
        "je range trois fils et en retire un depuis un second onglet",
        PILES,
    ),
    (
        "je coupe les deux onglets puis retrouve les lettres arrivées pendant la coupure",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/reprise.mjs"),
    ),
    (
        "je reçois le courrier de deux expéditeurs dans trois onglets ouverts",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/direct.mjs"),
    ),
    (
        "je rouvre la liste et le fil en cache puis refuse un expéditeur depuis un autre appareil",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/cache.mjs"),
    ),
    (
        "je consulte les en-têtes, télécharge, imprime et transfère une ancienne lettre dans le navigateur",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/originaux.mjs"),
    ),
    (VIDAGE, CORBEILLE),
    (
        "je déplace et copie des fils par le menu puis par le glisser dans le navigateur",
        RANGEMENT,
    ),
    (
        "j’organise les dossiers depuis le menu dans le navigateur",
        DOSSIERS,
    ),
    (
        "je déplace vers Indésirables puis refuse un expéditeur dans le navigateur",
        INDESIRABLES,
    ),
    (
        "je lis le Flux puis les Justificatifs dans le navigateur",
        FLUX,
    ),
    (
        "je classe un reçu puis j’étends ce choix à sa caisse dans le navigateur",
        CLASSEMENT,
    ),
    (
        "j’écris un message, l’enregistre trois fois puis le reprends dans le navigateur",
        BROUILLONS,
    ),
    (
        "je réponds à une lettre, à tous, puis je la transfère dans le navigateur",
        REPONSES,
    ),
    (
        "j’agrandis une réponse commencée sous sa lettre, la réduis, lis un autre fil puis la reprends dans le navigateur",
        AGRANDIR,
    ),
    (
        "je joins des fichiers à un brouillon dans le navigateur",
        PIECES,
    ),
    (
        "j’ouvre une lettre puis télécharge et prévisualise ses pièces dans le navigateur",
        RECUES,
    ),
    (
        "j’envoie trois messages par un serveur d’envoi qui refuse ou coupe selon le destinataire",
        INCERTAIN,
    ),
    (
        "deux boîtes écrivent chacune à une Léa, la mienne aussi à une adresse refusée, puis je commence une lettre",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/suggestions.mjs"),
    ),
    (
        "je lis au clavier le seul fil non lu, une conversation de trois lettres, puis des réponses y arrivent",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/conversation.mjs"),
    ),
    (
        "je travaille au clavier seul, de la connexion au retour aux résultats, puis ouvre et referme chaque surimpression",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/clavier.mjs"),
    ),
    (
        "j’ouvre la galerie des pièces depuis le menu, puis une pièce d’un nouvel expéditeur arrive au tri",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/galerie.mjs"),
    ),
    (
        "je confie mon jeton d’API puis crée, réordonne et désactive deux règles depuis l’écran Règles",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/regles.mjs"),
    ),
    (
        "une règle de l’hébergeur a classé dans un dossier le message d’un nouvel expéditeur, et un autre arrive en Réception",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/regle-dossier.mjs"),
    ),
    (
        "je commence un brouillon, change mon nom affiché et ma signature, puis envoie un nouveau message et ce brouillon",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/identite.mjs"),
    ),
    (
        "j’enregistre un modèle depuis la rédaction, l’insère dans deux brouillons, puis modifie le premier brouillon et le modèle",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/modeles.mjs"),
    ),
    (
        "une boîte enregistre un modèle au HTML actif qu’une autre boîte tente de lire, modifier et supprimer",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/modeles-comptes.mjs"
        ),
    ),
    (
        "j’importe un fichier dans Mes fichiers, le renomme, le range dans un dossier, le télécharge puis le supprime",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/mes-fichiers-ranger.mjs"
        ),
    ),
    (
        "je conserve une pièce reçue dans Mes fichiers, la joins à un nouveau message, renomme puis supprime l’original et envoie le message",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/mes-fichiers-copie.mjs"
        ),
    ),
    (
        "je remplis presque Mes fichiers puis joins à un brouillon une pièce qui dépasse le quota",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/mes-fichiers-quota.mjs"
        ),
    ),
    (
        "une boîte importe un fichier qu’une autre boîte tente de lire, renommer et supprimer",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/mes-fichiers-comptes.mjs"
        ),
    ),
    (
        "je choisis sept fils par page, puis l’administration impose cinq fils par page à toute l’instance",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/preferences-pages.mjs"
        ),
    ),
    (
        "je choisis la densité compacte, la lecture large, l’anglais et une signature, puis me reconnecte sur cet appareil et sur un autre",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/preferences-appareils.mjs"
        ),
    ),
    (
        "je choisis l’anglais sur la page de connexion, puis dans les préférences de ma boîte",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/preferences-langue.mjs"
        ),
    ),
    (
        "je presse Ctrl + Entrée sans le réglage, puis choisis le texte seul et le raccourci et presse Cmd + Entrée dans un nouveau message",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/redaction-texte.mjs"
        ),
    ),
    (
        "je consulte trois fils à traiter et en écarte un avant de répondre aux autres avec une pièce jointe",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/reponse-commune.mjs"
        ),
    ),
    (
        "je réponds au premier fil de la pile à la suite, ignore le deuxième et quitte le troisième en brouillon au clavier, puis reprends la série",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/repondre-a-la-suite.mjs"
        ),
    ),
    (
        "je réponds à la suite à trois fils par un serveur d’envoi qui refuse ou coupe selon le destinataire",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/repondre-a-la-suite-refus.mjs"
        ),
    ),
    (
        "la messagerie d’une boîte devient injoignable, une lettre arrive, puis je relance sa Réception depuis l’administration",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/exploitation.mjs"),
    ),
    (
        "je reconstruis l’index de recherche d’une boîte de quatre cents lettres pendant que sa titulaire lit la Réception",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/exploitation-index.mjs"
        ),
    ),
    (
        "deux boîtes se connectent, puis je désactive le profil du banc depuis l’administration",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/exploitation-profil.mjs"
        ),
    ),
    (
        "je programme un message pour demain à New York puis l’annule, et en programme un second dans quelques secondes",
        PROGRAMMATION,
    ),
    (
        "je règle un délai d’annulation de cinq secondes, envoie un message puis l’annule, et l’envoie de nouveau",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/delai-d-annulation.mjs"
        ),
    ),
    (
        "je garde ma clé et celle du correspondant, puis lui envoie une lettre signée et chiffrée avec une pièce",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/openpgp-envoi.mjs"),
    ),
    (
        "je reçois une lettre signée, la même altérée, une lettre signée par une clé inconnue et une lettre chiffrée, puis les ouvre",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/openpgp-lecture.mjs"
        ),
    ),
    (
        "je chiffre une lettre pour un correspondant sans clé, continue à écrire, puis décide de l’envoyer sans chiffrer",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/openpgp-sans-cle.mjs"
        ),
    ),
    (
        "je lis et réponds au doigt sur un téléphone de 390 × 844, puis parcours les écrans aux trois formats et à 200 %",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/telephone.mjs"),
    ),
    (
        "j’ouvre le lien profond d’une lettre sans session, depuis une autre boîte de ma session puis depuis une boîte étrangère",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/lien-profond.mjs"),
    ),
    (
        "une lettre arrive pendant un déplacement puis la messagerie recrée un dossier sous une étoile en attente",
        RECONSTRUCTION,
    ),
    (
        "je lis pendant l’indexation de dix mille lettres, précharge et ouvre une lettre lourde",
        PRECHARGEMENT,
    ),
    (
        "je lis cinq lettres lourdes en gardant un brouillon sur l’appareil dans un budget réduit",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/stockage-budget.mjs"
        ),
    ),
    (
        "le stockage de l’appareil se remplit pendant que j’écris un message",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/stockage-plein.mjs"
        ),
    ),
    (
        "le navigateur efface la base locale entre deux ouvertures",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/stockage-efface.mjs"
        ),
    ),
    (
        "j’écris un message sur un appareil partagé puis me déconnecte en l’enregistrant en ligne",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/appareil-partage.mjs"
        ),
    ),
    (
        "j’ouvre hors ligne une lettre jamais lue puis retrouve le réseau",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/hors-ligne.mjs"),
    ),
    (
        "j’ouvre en ligne une lettre que la messagerie ne livre pas du premier coup",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/relecture.mjs"),
    ),
    (
        "je cherche dans ma boîte des mots qu’une autre boîte emploie aussi",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/recherche.mjs"),
    ),
    (
        "je cherche depuis la loupe pendant qu’une réponse traîne",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/recherche-ecran.mjs"
        ),
    ),
    (
        "je combine des critères avancés dans des dossiers rangés en arbre",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/recherche-avancee.mjs"
        ),
    ),
    (
        "je cherche le texte de lettres que je n’ai pas encore lues",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/recherche-en-ligne.mjs"
        ),
    ),
    (
        "je cherche dans un dossier une lettre rangée dans un autre",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/recherche-avancee-ecran.mjs"
        ),
    ),
    (
        "je rédige le rapport d’un jeu de traces de mesure",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/budgets-latence.mjs"
        ),
    ),
    (
        "je définis dans Pli une absence du 4 au 8 janvier 2027 à l’heure de New York sans jeton fournisseur",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/absence.mjs"),
    ),
    (
        "je confie mon jeton d’API, puis redirige le courrier reçu vers deux adresses sans en garder de copie",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/absence-redirection.mjs"
        ),
    ),
    (
        "sans droit sur le répondeur de l’hébergeur, j’active la réponse aux nouveaux expéditeurs dans Pli et règle la redirection",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/absence-droit.mjs"),
    ),
    (
        "je lie mon kDrive dans les Réglages, puis joins un de ses fichiers à un nouveau message et l’envoie",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/kdrive.mjs"),
    ),
    (
        "je joins un fichier de kDrive à un brouillon, puis Infomaniak révoque l’accès et je rouvre le sélecteur",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/kdrive-revocation.mjs"
        ),
    ),
    (
        "kDrive tombe en panne, puis je lis un message, rédige un nouveau message et ouvre le sélecteur de kDrive",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/kdrive-panne.mjs"),
    ),
    (
        "une boîte lie son kDrive, qu’une autre boîte tente d’utiliser, puis l’administration désactive kDrive",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/kdrive-comptes.mjs"
        ),
    ),
    (
        "j’importe un fichier, insère son lien de partage dans un nouveau message et l’envoie, puis ouvre le lien sans session",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/liens.mjs"),
    ),
    (
        "je révoque un lien dans Mes fichiers, laisse expirer un autre, supprime le fichier d’un troisième et invente un jeton",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/liens-refus.mjs"),
    ),
    (
        "je prépare un brouillon, un envoi, des décisions de tri, une pile, un fichier et deux liens",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/sauvegarde-preparation.mjs"
        ),
    ),
    (
        "je relis l’instance restaurée",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/sauvegarde-relecture.mjs"
        ),
    ),
    (
        "le premier compte demande chaque ressource du second par son identifiant",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/isolation-identifiants.mjs"
        ),
    ),
    (
        "le premier compte réclame la boîte du second par l’en-tête de compte pour chaque ressource",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/isolation-entete.mjs"
        ),
    ),
    (
        "le second compte reçoit une lettre pendant que le premier écoute son flux, puis se déconnecte",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/isolation-sessions.mjs"
        ),
    ),
    (
        "je retrouve dans le navigateur un fil auquel j’ai répondu après une lettre restée non lue",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/fil-repondu.mjs"),
    ),
    (
        "je relève les icônes que déclare la page de Réception",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/icone.mjs"),
    ),
    (
        "je mesure la place de l’en-tête de la Réception en bureau et sur téléphone",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/entete.mjs"),
    ),
    (
        "je mesure les lignes de la Réception en bureau et sur téléphone",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/lignes.mjs"),
    ),
    (
        "j’envoie un message sans régler de délai, l’annule depuis la Réception, puis l’envoie de nouveau",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/envoi-annulable.mjs"
        ),
    ),
    (
        "je mesure la barre du haut sur deux grands écrans",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/barre.mjs"),
    ),
    (
        "je coche trois bulletins puis je marque tous les résultats de la recherche comme non lus",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/selection-recherche.mjs"
        ),
    ),
    (
        "je cherche un mot que trois lettres jamais lues contiennent",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/recherche-complete.mjs"
        ),
    ),
    (
        "je coche des plages de fils à la souris puis au clavier",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/selection-plage.mjs"
        ),
    ),
    (
        "j’ouvre une lettre commerciale mise en forme puis j’affiche ses images",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/lettre-mise-en-forme.mjs"
        ),
    ),
    (
        "je coche deux fils de la Réception réunie puis ouvre un fil par erreur et reviens",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/selection-au-retour.mjs"
        ),
    ),
    (
        "je coche des fils d’une longue liste et j’agis depuis la barre de la sélection",
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../bench/barre-selection.mjs"
        ),
    ),
    (
        "je consulte la protection du fil et autorise les images du catalogue",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/traceurs.mjs"),
    ),
    (
        "je crée un workflow, y ajoute un fil, le déplace puis supprime le tableau",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/workflows.mjs"),
    ),
    (
        "je garde un passage de la deuxième lettre, ouvre son clip et retire cet extrait",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/clips.mjs"),
    ),
    (
        "j’ouvre une lettre et j’agis depuis la barre sous elle",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/barre-lettre.mjs"),
    ),
    (
        "je clique sur l’avatar puis je parcours la page de compte",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/page-compte.mjs"),
    ),
    (
        "je règle le recyclage d’une boîte aux lettres datées et j’exclus un vieux bulletin",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/recyclage.mjs"),
    ),
    (
        "je classe un fil puis j’envoie une lettre, en bureau et sur téléphone",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/bulles.mjs"),
    ),
    (
        "j’écris une lettre et je parcours la barre d’envoi, en bureau et sur téléphone",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/redaction-hey.mjs"),
    ),
    (
        "j’envoie trois lettres à faire remonter sans réponse",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/remontees.mjs"),
    ),
    (
        "je consulte le guide du tri dans une nouvelle boîte",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/formation.mjs"),
    ),
    (
        "je trie trois nouveaux expéditeurs d’une boîte neuve en dépliant une lettre",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/tri-compact.mjs"),
    ),
    (
        "je quitte puis termine les nouveaux expéditeurs d’une boîte neuve",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/retour-tri.mjs"),
    ),
    (
        "je lis le Flux d’une boîte neuve, puis j’y reviens après une nouvelle lettre",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/flux-feed.mjs"),
    ),
    (
        "je choisis une boîte de la Réception réunie puis passe d’une liste à l’autre",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/portee-boites.mjs"),
    ),
];
// Début et fin de chaque étape, autour de la valeur attendue, et mesure rendue par la sonde.
pub(super) const MESURES: &[(&str, &str, &str)] = &[
    ("le fil garde ", " bandeau de protection", "bandeaux"),
    ("je vois ", " bouclier sur le message concerné", "insignes"),
    (
        "le détail associe ",
        " service reconnu à l’expéditeur",
        "services",
    ),
    ("le relais reçoit ", " demande avant mon accord", "avant"),
    (
        "le relais fournit ",
        " illustration après mon accord",
        "illustrations",
    ),
    (
        "le navigateur fait ",
        " appel direct aux sites de la lettre",
        "fuites",
    ),
    (
        "je vois ",
        " confirmation de sauvegarde du clip",
        "confirmations",
    ),
    (
        "je retrouve ",
        " extrait surligné après rechargement",
        "extraits",
    ),
    (
        "le clip ouvre ",
        " fois la lettre choisie dans le fil",
        "sources",
    ),
    ("il reste ", " clip après le retrait", "restants"),
    (
        "je retrouve ",
        " étapes nommées après rechargement",
        "etapes",
    ),
    (
        "je vois ",
        " pastille de workflow en réception",
        "pastilles",
    ),
    (
        "la colonne de départ contient ",
        " fiche après le déplacement",
        "depart",
    ),
    (
        "la colonne d’arrivée contient ",
        " fiche après rechargement",
        "arrivee",
    ),
    ("le fil affiche ", " fois la nouvelle étape", "progression"),
    ("il reste ", " workflow après la suppression", "tableaux"),
    ("le fil conserve ses ", " lettres", "lettres"),
    ("je retrouve ", " fil avec cette personne", "echanges"),
    (
        "la fiche rechargée affiche ",
        " fois le nom choisi dans le titre",
        "noms",
    ),
    ("le Flux contient ", " fil de cette expéditrice", "classes"),
    (
        "les autres expéditeurs conservent ",
        " fils en Réception",
        "intacts",
    ),
    ("l’avatar ouvre la page de compte ", " fois", "pages"),
    (
        "la page de compte montre ",
        " boîte avec son avatar et son nom au-dessus de son adresse",
        "boites",
    ),
    ("la page de compte propose ", " rubriques", "rubriques"),
    ("", " rubriques portent leur icône", "icones"),
    (
        "la page de compte propose ",
        " fois de se déconnecter à part sous les rubriques",
        "sorties",
    ),
    ("une rubrique s’ouvre au clavier ", " fois", "clavier"),
    ("Retour rend la Réception ", " fois", "retours"),
    (
        "la barre sous la lettre montre ",
        " commandes",
        "principales",
    ),
    ("", " commandes de la barre disent leur touche", "touches"),
    (
        "le menu Plus présente ",
        " actions en deux rangées de tuiles au-dessus des options du fil",
        "tuiles",
    ),
    (
        "le menu Plus propose ",
        " commandes secondaires",
        "secondaires",
    ),
    ("Échap rend le focus à Plus ", " fois", "rendus"),
    (
        "marquée non lue, la lettre revient ",
        " fois dans Nouveaux",
        "nouveaux",
    ),
    (
        "la barre de la sélection apparaît ",
        " fois à la première coche",
        "apparitions",
    ),
    ("la barre propose ", " actions avec leur touche", "touches"),
    (
        "au bout de la liste, la barre reste dans l’écran ",
        " fois",
        "restees",
    ),
    ("Maj+U fait passer ", " fils dans Nouveaux", "nouveaux"),
    ("fermer la barre décoche tout ", " fois", "fermees"),
    (
        "la Réception réunie montre ",
        " fils cochés avant le faux pas",
        "avant",
    ),
    (
        "le bouton précédent du navigateur en retrouve ",
        " cochés",
        "precedente",
    ),
    ("le bouton Retour du fil en retrouve ", " cochés", "retour"),
    (
        "le retour d’un fil de l’autre boîte en retrouve ",
        " cochés",
        "autreBoite",
    ),
    ("une action groupée en laisse ", " cochés", "apres"),
    (
        "la feuille de style de la lettre s’applique ",
        " fois",
        "styles",
    ),
    ("le titre du document s’affiche ", " fois", "titres"),
    (
        "la lettre contacte ",
        " images distantes avant mon choix",
        "avant",
    ),
    ("le logo prend la largeur de ", " pixels", "largeur"),
    ("le logo prend la hauteur de ", " pixels", "hauteur"),
    ("la bannière garde un rapport de ", " pour 1", "rapport"),
    ("la bannière déborde du cadre ", " fois", "debordements"),
    ("Maj+clic coche ", " fils d’un coup", "plage"),
    ("Échap laisse ", " fil coché", "videes"),
    ("Maj+J coche ", " fils au clavier", "clavier"),
    ("Ctrl+A coche les ", " fils affichés", "toutes"),
    ("Ctrl+clic coche ", " fil sans l’ouvrir", "basculees"),
    ("le fil cliqué avec Ctrl s’ouvre ", " fois", "ouvertures"),
    (
        "marquer la plage non lue en fait passer ",
        " dans Nouveaux",
        "nouveaux",
    ),
    (
        "l’index seul trouve ",
        " lettres par leur objet ou leur extrait",
        "index",
    ),
    (
        "la page de résultats en montre ",
        " une fois complétée par la messagerie",
        "trouvees",
    ),
    (
        "le mot apparaît en surbrillance dans ",
        " résultats avant toute ouverture",
        "passages",
    ),
    (
        "la messagerie signale ",
        " lettre trouvée hors de l’extrait",
        "distantes",
    ),
    (
        "chercher le nom de l’expéditeur propose ",
        " correspondant",
        "personnes",
    ),
    (
        "choisir ce correspondant applique ",
        " filtre d’expéditeur",
        "expediteurs",
    ),
    (
        "la barre garde ses commandes près du contenu ",
        " fois",
        "resserrees",
    ),
    (
        "l’adresse du compte prend de la place à l’écran ",
        " fois",
        "adresses",
    ),
    ("la rédaction rend la Réception ", " fois", "retours"),
    (
        "l’annulation rouvre le brouillon intact ",
        " fois",
        "rouvertures",
    ),
    (
        "l’encart annonce puis efface la lettre partie ",
        " fois",
        "confirmations",
    ),
    ("la plage de résultats contient ", " fils cochés", "plage"),
    (
        "la recherche montre ",
        " fils au moment de la commande",
        "affiches",
    ),
    (
        "après réouverture de la recherche je retrouve ",
        " bulletins non lus",
        "traites",
    ),
    (
        "les lignes sont amples et tiennent dans l’écran ",
        " fois",
        "amples",
    ),
    (
        "le courrier du jour affiche son heure seule ",
        " fois",
        "aujourdhui",
    ),
    (
        "le courrier de la veille affiche Hier à suivi de son heure ",
        " fois",
        "hier",
    ),
    (
        "le courrier plus ancien affiche sa date numérique ",
        " fois",
        "anciennes",
    ),
    (
        "la première lettre paraît dans le premier tiers de l’écran ",
        " fois",
        "tailles",
    ),
    ("la page déclare ", " icônes", "icones"),
    ("la page déclare ", " manifeste", "manifestes"),
    (
        "le webmail sert ",
        " de ces fichiers avec leur type",
        "servis",
    ),
    (
        "le manifeste annonce ",
        " tailles d’icône conformes",
        "tailles",
    ),
    (
        "le fil répondu figure ",
        " fois parmi les Nouveaux",
        "nouveaux",
    ),
    ("le fil répondu occupe le rang ", " des Déjà vus", "vus"),
    ("sa ligne porte le jour ", " de ma réponse", "jour"),
    (
        "marqué non lu, il revient au rang ",
        " des Nouveaux",
        "retour",
    ),
    (
        "l’exploitation montre la panne de la boîte ",
        " fois",
        "pannes",
    ),
    (
        "la relance ramène la boîte à jour en moins de quinze secondes ",
        " fois",
        "relances",
    ),
    (
        "la lettre arrivée pendant la panne est relevée ",
        " fois",
        "importees",
    ),
    (
        "le journal consigne l’interruption de la synchronisation ",
        " fois",
        "journal",
    ),
    (
        "les métriques donnent l’âge de la synchronisation de la boîte ",
        " fois",
        "metriques",
    ),
    (
        "journal et métriques citent ",
        " adresse complète du banc",
        "adresses",
    ),
    (
        "journal et métriques citent ",
        " objet de lettre du banc",
        "objets",
    ),
    (
        "la Réception se lit pendant la reconstruction ",
        " fois",
        "lectures",
    ),
    ("une lecture échoue ", " fois", "echecs"),
    ("la reconstruction réécrit ", " lettres", "reindexees"),
    (
        "la recherche retrouve une lettre par un mot de son seul objet ",
        " fois",
        "trouvees",
    ),
    ("la confirmation liste ", " comptes", "comptes"),
    ("elle masque l’adresse de ", " comptes", "masques"),
    ("après confirmation, ", " profil reste actif", "actifs"),
    (
        "une boîte du profil désactivé ne se connecte plus ",
        " fois",
        "refus",
    ),
    (
        "je vois une réponse à côté du message dans ",
        " cartes",
        "cartes",
    ),
    ("la consultation de la pile a créé ", " brouillon", "vides"),
    (
        "chaque réponse garde son fil, son destinataire et sa pièce jointe ",
        " fois",
        "separes",
    ),
    ("le fil écarté reste seul dans la pile ", " fois", "ecartes"),
    ("la série annonce la position de ", " fils", "annonces"),
    (
        "la réponse de ",
        " fils prend le focus à leur arrivée",
        "focus",
    ),
    (
        "après l’acceptation de la réponse, la pile compte ",
        " fils",
        "restants",
    ),
    ("seul le fil répondu quitte la pile ", " fois", "sortis"),
    (
        "la reprise retrouve le brouillon du troisième fil et son destinataire ",
        " fois",
        "repris",
    ),
    (
        "il reste ",
        " brouillon, celui du troisième fil",
        "brouillons",
    ),
    ("les correspondants reçoivent ", " lettre en tout", "recus"),
    ("une lettre reçue mêle deux fils ", " fois", "melanges"),
    (
        "la série passe au fil suivant après ",
        " envois",
        "passages",
    ),
    ("la réponse acceptée sort ", " fil de la pile", "sortis"),
    ("la réponse refusée laisse ", " fil dans la pile", "refuses"),
    (
        "la réponse coupée, à vérifier, laisse ",
        " fil dans la pile",
        "incertains",
    ),
    ("la page de la pile montre encore ", " fils", "retrouves"),
    (
        "l’échéance s’affiche à l’heure de New York ",
        " fois",
        "affichages",
    ),
    (
        "le message annulé garde son brouillon ",
        " fois",
        "brouillons",
    ),
    (
        "l’échéance du second message survit au redémarrage ",
        " fois",
        "gardees",
    ),
    (
        "le correspondant reçoit ",
        " lettre avant l’échéance",
        "avant",
    ),
    ("le correspondant reçoit ", " lettre en tout", "recus"),
    ("le décompte du délai s’affiche ", " fois", "decomptes"),
    (
        "l’envoi annulé laisse ",
        " lettre au correspondant",
        "annules",
    ),
    (
        "le nouvel envoi attend la fin du délai ",
        " fois",
        "attentes",
    ),
    (
        "le chargement initial contient ",
        " fichier OpenPGP",
        "initial",
    ),
    ("OpenPGP se charge dans ", " fichier à part", "separes"),
    (
        "la clé privée ou sa phrase figure dans ",
        " requête",
        "fuites",
    ),
    (
        "la lettre reçue montre ",
        " fois son texte ou sa pièce en clair",
        "clairs",
    ),
    ("le correspondant déchiffre ", " fois le texte", "textes"),
    ("le correspondant déchiffre ", " fois la pièce", "pieces"),
    ("le correspondant vérifie ", " fois la signature", "valides"),
    ("le lecteur annonce ", " signatures valides", "valides"),
    ("le lecteur annonce ", " signature invalide", "invalides"),
    (
        "le lecteur annonce ",
        " clé de vérification absente",
        "absentes",
    ),
    (
        "le lecteur déchiffre ",
        " lettre dans son cadre isolé",
        "dechiffrees",
    ),
    (
        "la boîte de dialogue nomme ",
        " adresse sans clé",
        "nommees",
    ),
    ("", " demande d’envoi part avant la décision", "avant"),
    ("la lettre reçue est en clair ", " fois", "claires"),
    (
        "l’écran explique où renseigner le jeton absent ",
        " fois",
        "explique",
    ),
    (
        "l’écran montre ",
        " règles dans l’ordre de l’hébergeur",
        "regles",
    ),
    (
        "l’ordre relu chez l’hébergeur suit le réordonnancement ",
        " fois",
        "ordre",
    ),
    (
        "l’écran et l’hébergeur montrent la même règle désactivée ",
        " fois",
        "desactivee",
    ),
    (
        "un refus de droits nomme le droit à demander ",
        " fois",
        "droit",
    ),
    (
        "après le refus, l’écran montre les ",
        " règles relues chez l’hébergeur",
        "relues",
    ),
    (
        "à la réouverture, l’ordre et l’état des règles concordent avec l’hébergeur ",
        " fois",
        "reouverture",
    ),
    (
        "le dossier choisi par la règle montre le message classé ",
        " fois",
        "classe",
    ),
    ("le Screener attend ", " expéditeur", "attente"),
    (
        "le message classé attend au Screener ",
        " fois",
        "classe_attente",
    ),
    (
        "le nouveau message s’ouvre avec le nouveau nom et la nouvelle signature ",
        " fois",
        "nouveau",
    ),
    (
        "le brouillon commencé avant garde son expéditeur et son texte ",
        " fois",
        "garde",
    ),
    ("le correspondant reçoit ", " lettres", "recus"),
    ("le correspondant reçoit ", " lettre", "recus"),
    (
        "la nouvelle lettre part sous le nouveau nom affiché ",
        " fois",
        "nomme",
    ),
    (
        "la nouvelle lettre porte la signature en texte et en HTML ",
        " fois",
        "signe",
    ),
    (
        "le brouillon commencé avant part sans nom affiché ",
        " fois",
        "anonyme",
    ),
    (
        "le brouillon commencé avant part sans la signature ",
        " fois",
        "sans_signature",
    ),
    (
        "sans le réglage, Ctrl + Entrée laisse le message dans la rédaction ",
        " fois",
        "sans",
    ),
    (
        "en texte seul, la rédaction s’écrit dans une zone de texte ",
        " fois",
        "zone",
    ),
    (
        "avec le réglage, Cmd + Entrée envoie le message ",
        " fois",
        "avec",
    ),
    ("la lettre écrite en texte compte ", " partie HTML", "html"),
    (
        "la lettre écrite en texte porte le texte saisi ",
        " fois",
        "texte",
    ),
    (
        "Entrée ouvre le fil de la ligne au focus ",
        " fois",
        "entree",
    ),
    (
        "les flèches mènent du dernier en-tête au premier ",
        " fois",
        "fleches",
    ),
    (
        "Entrée déplie la lettre dont l’en-tête a le focus ",
        " fois",
        "deplie",
    ),
    (
        "déplier cette lettre antérieure déplace son en-tête de ",
        " pixel",
        "saut",
    ),
    (
        "Retour place le focus sur la ligne venue à la place du fil lu ",
        " fois",
        "voisin",
    ),
    (
        "accepter la réponse d’une expéditrice jamais admise ramène le fil lu en tête des Nouveaux ",
        " fois",
        "admise",
    ),
    (
        "liste ouverte, une réponse admise ramène le fil lu en tête des Nouveaux ",
        " fois",
        "nouveaux",
    ),
    ("le parcours au clavier seul aboutit ", " fois", "parcours"),
    (
        "taper « réunion » dans le corps saisit le mot entier ",
        " fois",
        "reunion",
    ),
    (
        "les lettres S et R tapées dans les champs y restent ",
        " fois",
        "lettres",
    ),
    (
        "Échap ferme la surimpression et rend le focus à son déclencheur ",
        " fois",
        "surimpressions",
    ),
    ("la galerie montre ", " fois le PDF du jeu de base", "pdf"),
    (
        "le lien de ce PDF ouvre sa lettre source ",
        " fois",
        "source",
    ),
    (
        "le type PDF et l’expéditeur de la caisse retiennent ",
        " pièce",
        "combines",
    ),
    (
        "le type PDF et une expéditrice d’images retiennent ",
        " pièce",
        "croises",
    ),
    (
        "la galerie montre ",
        " pièce de l’expéditeur en attente au tri",
        "tri",
    ),
    (
        "accepter cet expéditeur fait paraître ",
        " pièce",
        "acceptee",
    ),
    (
        "la galerie montre ",
        " pièce d’une autre boîte",
        "autre_boite",
    ),
    (
        "le chargement initial contient ",
        " fois le code de la galerie",
        "initial",
    ),
    (
        "l’ouverture de la galerie charge son code à part ",
        " fois",
        "decoupe",
    ),
    ("le menu monte du bas de l’écran ", " fois", "menu_bas"),
    ("le menu ouvre la Réception ", " fois", "reception"),
    (
        "toucher l’objet du troisième fil ouvre ce fil ",
        " fois",
        "fil",
    ),
    (
        "toucher Répondre montre l’éditeur et Envoyer ",
        " fois",
        "editeur",
    ),
    (
        "le clavier ouvert laisse à portée Envoyer et les destinataires ",
        " fois",
        "clavier",
    ),
    (
        "Retour restitue la section, le rang et le défilement ",
        " fois",
        "retour",
    ),
    (
        "le retour du navigateur restitue la section, le rang et le défilement ",
        " fois",
        "historique",
    ),
    (
        "les écrans débordent de côté ",
        " fois aux trois formats et à 200 %",
        "debordements",
    ),
    ("", " commandes offrent moins de 44 px au doigt", "petites"),
    (
        "la connexion ramène à la lettre du lien ",
        " fois",
        "apres_connexion",
    ),
    (
        "le lien rétablit la boîte de ma session qui lit la lettre ",
        " fois",
        "retablie",
    ),
    (
        "une boîte étrangère voit ",
        " fois la lettre du lien",
        "autre_boite",
    ),
    (
        "une boîte étrangère est renvoyée à sa Réception ",
        " fois",
        "refus",
    ),
    ("À propose ", " fois la Léa acceptée de ma boîte", "a"),
    ("Cc propose ", " fois la Léa acceptée de ma boîte", "cc"),
    ("Cci propose ", " fois la Léa acceptée de ma boîte", "cci"),
    (
        "les flèches puis Entrée ajoutent ",
        " destinataire nommé depuis la liste",
        "reprises",
    ),
    (
        "les suggestions montrent ",
        " adresse refusée par le serveur d’envoi",
        "refuses",
    ),
    (
        "les suggestions montrent ",
        " correspondant qui m’a écrit sans réponse",
        "expediteurs",
    ),
    (
        "l’autre boîte voit ",
        " destinataire de la mienne",
        "autre_boite",
    ),
    (
        "Entrée garde ",
        " adresse inédite saisie devant la liste ouverte",
        "inedits",
    ),
    (
        "le cache garde ",
        " des deux premières lectures",
        "anciennes",
    ),
    (
        "le cache garde ",
        " copie de la dernière lecture",
        "recentes",
    ),
    (
        "l’appareil garde ",
        " brouillon écrit avant ces lectures",
        "brouillons",
    ),
    (
        "l’interface annonce ",
        " fois le stockage plein",
        "annonces",
    ),
    (
        "la messagerie et l’éditeur gardent ",
        " fois le texte complet",
        "textes",
    ),
    (
        "l’interface annonce ",
        " effacement des copies locales",
        "effacements",
    ),
    (
        "la Réception relue depuis le serveur affiche ",
        " fils",
        "fils",
    ),
    ("la page relue affiche ", " alerte", "erreurs"),
    (
        "la connexion partagée pose ",
        " cookie durable",
        "persistants",
    ),
    (
        "la déconnexion propose ",
        " fois d’enregistrer le brouillon",
        "propositions",
    ),
    (
        "la messagerie garde ",
        " brouillon enregistré avant la déconnexion",
        "brouillons",
    ),
    (
        "le navigateur garde ",
        " trace personnelle après la déconnexion",
        "traces",
    ),
    (
        "la lettre s’affiche après ",
        " lectures de son contenu, sans clic",
        "lectures",
    ),
    (
        "la lettre annonce ",
        " fois un contenu disponible à la reconnexion",
        "attentes",
    ),
    (
        "la reconnexion affiche ",
        " contenu de la lettre",
        "contenus",
    ),
    ("le refus simulé laisse ", " lettres dans le fil", "rendues"),
    ("l’interface annonce ", " refus de la messagerie", "refus"),
    ("le fil garde ", " lettres après rechargement", "gardes"),
    (
        "la messagerie reçoit ",
        " lettre de ce fil dans la Corbeille",
        "jetes",
    ),
    ("la Corbeille montre ", " lettre de ce fil", "en_corbeille"),
    (
        "la restauration réunit ",
        " lettres en Réception",
        "restaures",
    ),
    (
        "chaque demande ajoute ",
        " fils toutes boîtes confondues",
        "tranche",
    ),
    (
        "les trois pages contiennent ",
        " fils distincts",
        "visibles",
    ),
    ("la mise à jour transmet ", " résumé de fil", "resumes"),
    (
        "le navigateur relit ",
        " pages complètes après la modification",
        "pages",
    ),
    (
        "la réception commune affiche ",
        " fils avec leur adresse d’origine",
        "reperes",
    ),
    (
        "après reconnexion je retrouve ",
        " étiquette personnalisée sur les fils de la boîte choisie",
        "etiquettes",
    ),
    (
        "le témoin reçoit ",
        " réponse de la boîte qui a reçu le message",
        "signatures",
    ),
    (
        "les serveurs de courrier gardent ",
        " originaux lus chacun dans la réception de sa boîte",
        "lus",
    ),
    (
        "la sélection commune produit ",
        " opérations adressées à leur boîte",
        "lots",
    ),
    (
        "la seconde boîte garde ",
        " expéditeur en attente après la décision de la première",
        "attente",
    ),
    (
        "le destinataire reçoit ",
        " lettre signée par la seconde boîte",
        "expediteurs",
    ),
    (
        "après vérification et avant confirmation je garde ",
        " boîte rattachée",
        "avant",
    ),
    (
        "le guide de changement de boîte montre ",
        " étiquettes colorées",
        "etiquettes",
    ),
    ("je vois ", " réceptions indépendantes", "listes"),
    ("le direct annonce ", " comptes distincts", "evenements"),
    (
        "je retrouve ",
        " brouillons distincts dans leur boîte",
        "brouillons",
    ),
    (
        "la lecture sous la mauvaise boîte répond ",
        " au navigateur",
        "refus",
    ),
    (
        "je retrouve ",
        " points de lecture après le changement de boîte",
        "retours",
    ),
    (
        "après le retrait il reste ",
        " boîte rattachée",
        "restantes",
    ),
    (
        "le navigateur garde ",
        " entrées en cache pour la boîte retirée",
        "caches_retires",
    ),
    (
        "la boîte retirée possède encore ",
        " lettre originale chez son hébergeur",
        "lettres_distantes",
    ),
    (
        "le navigateur soumet ",
        " demande pour les deux clics",
        "clics",
    ),
    ("le rejeu HTTP retrouve ", " reçu identique", "recus"),
    (
        "le destinataire reçoit ",
        " exemplaire de la réponse",
        "livres",
    ),
    (
        "la boîte personnelle contient ",
        " copie dans Envoyés",
        "copies",
    ),
    ("le message reçu expose ", " adresse en copie cachée", "cci"),
    (
        "le destinataire retrouve ",
        " pièce jointe complète",
        "pieces",
    ),
    ("la conversation contient ", " réponse envoyée", "reponses"),
    (
        "il reste ",
        " brouillon témoin dans la messagerie",
        "brouillons",
    ),
    (
        "le rechargement immédiat retrouve ",
        " texte saisi",
        "recharges",
    ),
    (
        "la messagerie reçoit ",
        " dernière version après la coupure",
        "horsligne",
    ),
    (
        "après lecture d’un autre fil je reprends ",
        " sélection au même endroit",
        "curseurs",
    ),
    (
        "les deux onglets conservent ",
        " textes distincts dans la messagerie",
        "versions",
    ),
    (
        "la liste des brouillons identifie ",
        " version en conflit",
        "conflits",
    ),
    (
        "la pile Répondre plus tard affichait ",
        " fils avant le retrait",
        "plus_tard",
    ),
    (
        "la liste de Réception garde ",
        " doublon des fils à traiter",
        "doublons",
    ),
    (
        "la liste de Réception retrouve ",
        " fil après le retrait",
        "revenus",
    ),
    ("la pile De côté affichait ", " fil", "de_cote"),
    (
        "déplier au clavier ouvre ",
        " fois le fil choisi",
        "ouverts",
    ),
    (
        "le premier onglet garde ",
        " fil dans Répondre plus tard après le retrait",
        "restants",
    ),
    (
        "le rangement conserve le dossier et l’étoile de ",
        " lettres",
        "intacts",
    ),
    (
        "les deux piles contiennent encore ",
        " fils en tout",
        "conserves",
    ),
    (
        "le rattrapage remet ",
        " onglets à la même révision",
        "onglets",
    ),
    (
        "l’ancien journal provoque ",
        " reprise par instantané",
        "instantane",
    ),
    ("une annonce dupliquée ajoute ", " fil en trop", "doublons"),
    (
        "les trois onglets partagent ",
        " connexion de notification",
        "connexions",
    ),
    ("le courrier admis apparaît dans ", " onglets", "onglets"),
    ("le nouvel expéditeur ajoute ", " adresse au tri", "attente"),
    (
        "le cache restitue ",
        " vues avant la réponse de l’API",
        "chaudes",
    ),
    (
        "la reconnexion affiche ",
        " fois la ligne de l’expéditeur refusé",
        "anciennes",
    ),
    (
        "l’appareil sans consentement crée ",
        " base locale",
        "partages",
    ),
    (
        "le menu propose ",
        " actions directes pour répondre et transférer",
        "principales",
    ),
    ("le menu décale le message de ", " pixels", "decalage"),
    ("un clic en dehors laisse ", " menu ouvert", "ouverts"),
    (
        "le téléchargement reproduit ",
        " original octet pour octet",
        "originaux",
    ),
    (
        "le brouillon contient ",
        " lettre d’origine lisible",
        "copies",
    ),
    (
        "les actions sur l’original marquent ",
        " lettre lue",
        "marques",
    ),
    ("la liste perd ", " fils avant toute réponse", "immediats"),
    (
        "le fil consulté reste avec ",
        " lettre lue en Réception",
        "consultes",
    ),
    ("la messagerie range ", " lettre dans Atelier", "confirmes"),
    (
        "le refus ramène ",
        " fil sélectionné en Réception",
        "revenus",
    ),
    (
        "le déplacement rejoué rend ",
        " résultat identique",
        "identiques",
    ),
    (
        "la reprise porte à ",
        " le nombre de lettres dans Atelier",
        "classes",
    ),
    (
        "la lecture du premier fil a déplacé ",
        " lettre",
        "deplaces",
    ),
    (
        "la suppression retire ",
        " fil avant toute réponse et sans confirmation",
        "immediats",
    ),
    (
        "avant la réponse de la messagerie, je vois ",
        " notification de suppression",
        "provisoires",
    ),
    (
        "après la réponse, une seule bulle confirme ",
        " fil mis dans la Corbeille",
        "individuel",
    ),
    (
        "après la suppression groupée, une seule bulle confirme ",
        " fils mis dans la Corbeille",
        "groupe",
    ),
    ("la restauration ramène ", " lettre en Réception", "revenus"),
    ("Réception compte alors ", " fils", "reception"),
    ("la corbeille compte alors ", " fil", "restants"),
    (
        "le vidage annulé garde ",
        " lettres dans la corbeille",
        "gardes",
    ),
    (
        "la suppression définitive épargne ",
        " lettre non ciblée",
        "epargnes",
    ),
    (
        "le vidage confirmé laisse ",
        " lettre dans la corbeille",
        "videe",
    ),
    (
        "le menu et le glisser produisent ",
        " même opération sur leur lot",
        "memes",
    ),
    (
        "la copie laisse le fil dans ",
        " dossiers de la boîte",
        "copies",
    ),
    (
        "le dossier disparu est annoncé pour ",
        " fil en attente d’un autre choix",
        "annonces",
    ),
    (
        "le sélecteur propose ",
        " dossier d’un autre compte",
        "etrangers",
    ),
    (
        "le dernier choix porte à ",
        " le nombre de lettres du dossier",
        "ranges",
    ),
    (
        "le sélecteur propose ",
        " fois le sous-dossier renommé sans rechargement",
        "renommes",
    ),
    (
        "le dossier masqué garde ",
        " entrée dans le menu et le sélecteur",
        "masques",
    ),
    (
        "le dossier réaffiché retrouve ",
        " entrées dans le menu et le sélecteur",
        "reaffiches",
    ),
    (
        "le déplacement vers Indésirables laisse ",
        " fil en Réception",
        "laisses",
    ),
    ("les Indésirables comptent alors ", " fils", "indesirables"),
    (
        "le déplacement vers Indésirables crée ",
        " décision de tri",
        "decisions",
    ),
    (
        "la sortie des Indésirables porte Réception à ",
        " fils",
        "revenus",
    ),
    ("les Indésirables gardent ensuite ", " fil", "restants"),
    (
        "le refus d’un expéditeur déplace ",
        " lettre vers Indésirables",
        "refusees",
    ),
    ("le Flux montre ", " carte de lecture", "cartes"),
    ("la carte affiche ", " aperçu de sa lettre", "apercus"),
    (
        "lire cet aperçu marque ",
        " lettre comme lue dans la messagerie",
        "lus",
    ),
    (
        "la carte rejoint ",
        " fois sa lettre dans son fil",
        "rejoints",
    ),
    (
        "les Justificatifs listent ",
        " reçus du plus récent au plus ancien",
        "recus",
    ),
    (
        "le reçu classé quitte ",
        " ligne des Justificatifs avant toute réponse",
        "immediats",
    ),
    (
        "la Réception compte après ce geste ",
        " reçu de la caisse",
        "classes",
    ),
    (
        "le reçu suivant de la caisse arrive ",
        " fois aux Justificatifs",
        "suivants",
    ),
    (
        "le choix pour les prochains messages modifie ",
        " décision de tri",
        "regles",
    ),
    (
        "la Réception compte après ce choix ",
        " reçus de la caisse",
        "reception",
    ),
    (
        "la messagerie garde ",
        " lettres dans sa boîte de réception",
        "lettres",
    ),
    (
        "le collage de deux adresses crée ",
        " destinataires",
        "colles",
    ),
    (
        "la correction d’une adresse retire ",
        " signalement",
        "corrigees",
    ),
    (
        "la rédaction affiche ",
        " annonce de sauvegarde pendant la saisie et le dépôt",
        "annonces",
    ),
    (
        "la messagerie garde ",
        " lettre dans Brouillons après trois enregistrements",
        "copies",
    ),
    (
        "la reprise retrouve ",
        " fois les destinataires, l’objet et le contenu",
        "intacts",
    ),
    (
        "le double-clic sur le brouillon le lit ",
        " fois",
        "sessions",
    ),
    (
        "la version attendue périmée écrase ",
        " brouillon",
        "ecrasees",
    ),
    (
        "la réponse s’adresse ",
        " fois à la seule adresse de réponse",
        "cibles",
    ),
    (
        "le brouillon déposé porte ",
        " fois les liens de la conversation",
        "liens",
    ),
    (
        "la citation réintroduit ",
        " contenu actif ou image distante",
        "pieges",
    ),
    (
        "fermer la rédaction complète rouvre ",
        " fois le fil d’origine",
        "retours",
    ),
    (
        "la commande de réponse porte ",
        " badge de brouillon après rechargement",
        "badges",
    ),
    (
        "le rechargement de la réponse rapide retrouve ",
        " dernière saisie",
        "textes",
    ),
    (
        "la réponse à tous garde ",
        " fois l’adresse du compte",
        "propres",
    ),
    (
        "la réponse à tous compte ",
        " destinataire en double",
        "doublons",
    ),
    (
        "le transfert reprend ",
        " pièce jointe par référence",
        "reprises",
    ),
    (
        "l’agrandissement garde ",
        " fois le texte, la signature, les destinataires et le brouillon",
        "memes",
    ),
    (
        "la rédaction complète reprend ",
        " fois la saisie à l’endroit du curseur",
        "curseurs",
    ),
    (
        "la reprise après un autre fil retrouve ",
        " fois le texte complété",
        "reprises",
    ),
    (
        "la messagerie garde ",
        " brouillon de cette réponse dans Brouillons",
        "brouillons",
    ),
    (
        "le webmail connaît ",
        " brouillon après tout le parcours",
        "serveur",
    ),
    (
        "la fermeture rouvre ",
        " fois le fil d’origine sur sa lettre",
        "retours",
    ),
    (
        "le transfert affiche ",
        " pour cent après son premier morceau",
        "progression",
    ),
    (
        "l’annulation arrête ",
        " transfert en gardant ce qui est arrivé",
        "annules",
    ),
    (
        "la reprise repart ",
        " fois de ce que le serveur a reçu",
        "reprises",
    ),
    (
        "la panne d’un transfert laisse ",
        " texte intact, objet compris",
        "textes",
    ),
    ("le fichier en panne est repris ", " fois", "repris"),
    ("un autre fichier en panne est retiré ", " fois", "retires"),
    (
        "le fichier trop gros est refusé ",
        " fois avec la taille autorisée",
        "refuses",
    ),
    (
        "le brouillon garde ",
        " pièces jointes après ce refus",
        "gardes",
    ),
    (
        "le rechargement signale ",
        " pièce à joindre à nouveau",
        "a_rejoindre",
    ),
    (
        "l’ouverture de la lettre lance ",
        " téléchargement de pièce",
        "requetes",
    ),
    (
        "le reçu PDF téléchargé garde ",
        " fois l’empreinte de l’original",
        "identiques",
    ),
    (
        "la grande pièce téléchargée garde ",
        " fois l’empreinte de l’original",
        "grandes",
    ),
    ("la grande pièce avance par paliers ", " fois", "flux"),
    (
        "les pièces HTML et SVG restent ",
        " simples fichiers à télécharger",
        "inertes",
    ),
    (
        "la pièce demandée depuis une autre boîte répond ",
        "",
        "refus",
    ),
    (
        "l’aperçu de l’image s’ouvre ",
        " fois dans un cadre sans droits",
        "apercus",
    ),
    (
        "l’écran nomme ",
        " destinataire refusé parmi les trois",
        "refuses",
    ),
    (
        "l’écran nomme ",
        " destinataires acceptés parmi les trois",
        "acceptes",
    ),
    (
        "la coupure après la lettre laisse ",
        " envoi à vérifier",
        "a_verifier",
    ),
    (
        "le destinataire de la lettre coupée la reçoit ",
        " fois sans second envoi",
        "livres",
    ),
    (
        "la lettre retrouvée dans Envoyés passe ",
        " fois à acceptée sans action",
        "confirmes",
    ),
    (
        "Envoyés garde ",
        " exemplaire de la lettre coupée",
        "copies",
    ),
    ("le refus définitif laisse ", " brouillon intact", "intacts"),
    ("la liste des envois compte ", " envois", "envois"),
    (
        "la suppression depuis un autre client disparaît ",
        " fois à la reconnexion",
        "supprimees",
    ),
    (
        "l’arrivée pendant le déplacement attend ",
        " fois dans le tri",
        "arrivees",
    ),
    (
        "le déplacement range ",
        " fois sa lettre dans Archives",
        "archivees",
    ),
    (
        "l’étoile en attente sur l’ancien UID passe ",
        " fois à vérifier",
        "a_verifier",
    ),
    (
        "la lettre qui a repris l’UID garde ",
        " fois ses indicateurs",
        "intactes",
    ),
    (
        "le dossier reconstruit montre ",
        " lettres sans doublon",
        "lettres",
    ),
    (
        "la pile Répondre plus tard garde ",
        " fil du dossier reconstruit",
        "marques",
    ),
    (
        "le tri garde ",
        " lettre en attente après la reconstruction",
        "tri",
    ),
    (
        "la lecture pendant l’indexation est servie ",
        " fois avant le lot suivant",
        "servies",
    ),
    (
        "deux demandes simultanées du même corps font ",
        " récupération sur la messagerie",
        "recuperations",
    ),
    (
        "le corps préchargé reste non lu ",
        " fois dans le webmail",
        "webmail",
    ),
    (
        "le corps préchargé reste non lu ",
        " fois sur la messagerie",
        "imap",
    ),
    (
        "la lecture au clavier précharge ",
        " corps voisin",
        "clavier",
    ),
    (
        "en économie de données, la lecture au clavier précharge ",
        " corps",
        "economie",
    ),
    (
        "le préchargement de la lettre lourde la récupère ",
        " fois",
        "lourdes",
    ),
    (
        "ouverte par l’utilisateur, la lettre lourde se lit ",
        " fois",
        "ouvertes",
    ),
    ("la recherche par objet trouve ", " fil", "objet"),
    ("la recherche par expéditeur trouve ", " fil", "expediteur"),
    (
        "la recherche dans le texte d’une lettre lue trouve ",
        " fil",
        "texte",
    ),
    (
        "les résultats montrent ",
        " fil d’un autre compte",
        "autres",
    ),
    (
        "la recherche des relevés tient en ",
        " pages de deux fils",
        "pages",
    ),
    ("ces pages réunissent ", " relevés distincts", "fils"),
    (
        "sans le tri, la lettre refusée apparaît ",
        " fois",
        "sans_tri",
    ),
    (
        "avec le tri, la lettre refusée apparaît ",
        " fois",
        "avec_tri",
    ),
    ("la liste courte propose ", " relevés", "courte"),
    (
        "après la réponse tardive, la liste montre ",
        " fil",
        "apres_retard",
    ),
    (
        "la réponse tardive affiche ",
        " relevé de la recherche dépassée",
        "perdus",
    ),
    ("le résultat ouvre la lettre ", " de son fil", "rang"),
    ("le fil déplie ", " fois la lettre trouvée", "deplie"),
    (
        "le dossier étendu compte ",
        " rapports sans critère",
        "rapports",
    ),
    (
        "le dossier seul trouve ",
        " fil avec les critères",
        "dossier",
    ),
    (
        "le dossier avec ses sous-dossiers trouve ",
        " fils avec les critères",
        "arbre",
    ),
    (
        "tous les dossiers trouvent ",
        " fils avec les critères",
        "tout",
    ),
    ("l’index seul trouve ", " fil", "index"),
    ("la couverture compte ", " lettres connues", "lettres"),
    ("la couverture compte ", " textes indexés", "textes"),
    ("la recherche en ligne trouve ", " fils", "en_ligne"),
    ("la messagerie complète ", " recherches", "complete"),
    (
        "la page explique ",
        " fois le périmètre et les critères",
        "explique",
    ),
    ("chercher dans tous les dossiers trouve ", " fil", "elargi"),
    (
        "le panneau avancé montre ",
        " critères retirables",
        "criteres",
    ),
    (
        "la recherche garde ",
        " fil avec le critère ajouté",
        "garde",
    ),
    (
        "le rapport décrit ",
        " parcours avec médiane, p95, erreurs et conditions",
        "parcours",
    ),
    ("il dit ", " budget atteint", "atteints"),
    (
        "il explique ",
        " budget manqué par sa cause probable",
        "manques",
    ),
    ("il mesure à part ", " parcours sans budget", "sans_budget"),
    (
        "il sépare navigateur, serveur et réseau pour ",
        " parcours",
        "separes",
    ),
    (
        "le serveur en service annonce ",
        " fois son temps de traitement",
        "annonce",
    ),
    (
        "sans préférence, la première page de Réception compte ",
        " fils",
        "defaut",
    ),
    (
        "avec sept fils par page choisis, la première page en compte ",
        " fils",
        "choisis",
    ),
    (
        "imposée par l’administration, la première page en compte ",
        " fils",
        "imposes",
    ),
    (
        "l’écran des préférences montre la taille héritée et non modifiable ",
        " fois",
        "fige",
    ),
    (
        "le serveur refuse de changer la taille imposée ",
        " fois",
        "refuse",
    ),
    (
        "après reconnexion, cet appareil garde sa densité et sa largeur de lecture ",
        " fois",
        "garde",
    ),
    ("l’autre appareil s’ouvre en anglais ", " fois", "anglais"),
    (
        "l’autre appareil reprend la signature ",
        " fois",
        "signature",
    ),
    (
        "l’autre appareil garde sa propre densité et sa largeur ",
        " fois",
        "propres",
    ),
    (
        "en français, la page de connexion montre ses libellés du dictionnaire ",
        " fois",
        "detectes",
    ),
    (
        "en anglais, la page de connexion garde ",
        " libellé français",
        "connexion",
    ),
    (
        "la page de connexion reste en anglais à la visite suivante ",
        " fois",
        "retenue",
    ),
    (
        "en anglais, le courrier garde ",
        " libellé français",
        "courrier",
    ),
    (
        "après l’import, l’espace utilisé est de ",
        " octets",
        "importe",
    ),
    (
        "le fichier renommé paraît dans son dossier ",
        " fois",
        "range",
    ),
    (
        "le fichier téléchargé a le contenu importé ",
        " fois",
        "identique",
    ),
    (
        "après la suppression, l’espace utilisé est de ",
        " octets",
        "apres",
    ),
    (
        "le correspondant reçoit ",
        " lettre de Mes fichiers",
        "recues",
    ),
    (
        "la pièce reçue par le correspondant a le contenu d’origine ",
        " fois",
        "identique",
    ),
    (
        "le menu permet d’ouvrir la copie PDF par ",
        " accès distincts",
        "acces",
    ),
    (
        "la rédaction dit l’espace nécessaire et l’espace libre ",
        " fois",
        "dit",
    ),
    (
        "le brouillon garde son objet et son texte ",
        " fois",
        "garde",
    ),
    ("le brouillon relu compte ", " pièce jointe", "pieces"),
    ("l’autre boîte essuie ", " refus", "refus"),
    (
        "le fichier reste intact et invisible de l’autre boîte ",
        " fois",
        "intact",
    ),
    (
        "les deux brouillons reçoivent l’objet et le corps du modèle ",
        " fois",
        "inseres",
    ),
    (
        "après la modification du premier brouillon, le second garde le contenu du modèle ",
        " fois",
        "second",
    ),
    (
        "après la modification du premier brouillon, le modèle garde son contenu ",
        " fois",
        "modele",
    ),
    (
        "après la modification du modèle, les deux brouillons gardent leur contenu ",
        " fois",
        "brouillons",
    ),
    (
        "le modèle enregistré ne garde ni script ni gestionnaire d’évènement ",
        " fois",
        "assaini",
    ),
    ("l’autre boîte voit ", " modèle", "visibles"),
    ("l’autre boîte essuie ", " refus sur les modèles", "refus"),
    (
        "la boîte garde sa réponse dans Pli pour les seuls expéditeurs acceptés ",
        " fois",
        "relue",
    ),
    (
        "la période relue commence et finit aux instants de New York ",
        " fois",
        "instants",
    ),
    (
        "l’écran écrit la période à l’heure de New York ",
        " fois",
        "fuseau",
    ),
    (
        "après l’arrêt, Pli garde le texte mais ne répond plus ",
        " fois",
        "arretee",
    ),
    (
        "l’écran montre ",
        " adresses de destination relues chez l’hébergeur",
        "cibles",
    ),
    (
        "l’écran dit qu’aucune copie ne reste dans la boîte ",
        " fois",
        "copie",
    ),
    (
        "l’hébergeur redirige sans copie vers les adresses saisies ",
        " fois",
        "hebergeur",
    ),
    (
        "Pli active la réponse pour les nouveaux expéditeurs malgré ce refus ",
        " fois",
        "droit",
    ),
    (
        "la redirection réglée malgré ce refus est relue chez l’hébergeur ",
        " fois",
        "redirection",
    ),
    (
        "l’hébergeur ne garde aucune réponse active ",
        " fois",
        "aucune",
    ),
    (
        "les Réglages montrent le kDrive lié et ses autorisations ",
        " fois",
        "lie",
    ),
    (
        "le correspondant reçoit ",
        " lettre avec la pièce de kDrive",
        "recues",
    ),
    (
        "la pièce reçue a le contenu du fichier de kDrive ",
        " fois",
        "identique",
    ),
    (
        "le sélecteur dit que l’accès est révoqué ",
        " fois",
        "revoque",
    ),
    (
        "le sélecteur ne propose plus aucun fichier ",
        " fois",
        "vide",
    ),
    (
        "le brouillon garde son objet, son texte et ",
        " pièce jointe",
        "pieces",
    ),
    (
        "les Réglages disent que l’accès est révoqué ",
        " fois",
        "reglages",
    ),
    ("la lecture du message reste possible ", " fois", "lecture"),
    (
        "la rédaction enregistre le brouillon ",
        " fois",
        "redaction",
    ),
    (
        "seul le sélecteur de kDrive signale la panne ",
        " fois",
        "panne",
    ),
    ("l’autre boîte essuie ", " refus sur kDrive", "refus"),
    ("l’autre boîte ne voit aucun kDrive lié ", " fois", "aucun"),
    (
        "une fois kDrive désactivé, la rédaction ne le propose plus ",
        " fois",
        "absent",
    ),
    (
        "une fois kDrive désactivé, le chargement initial ne lit plus kDrive ",
        " fois",
        "silence",
    ),
    (
        "la rédaction annonce l’échéance et la portée du lien ",
        " fois",
        "annonce",
    ),
    ("le correspondant reçoit le lien dans ", " lettre", "recues"),
    (
        "le lien ouvert sans session télécharge le fichier à l’identique ",
        " fois",
        "identique",
    ),
    ("la base ne garde le jeton que haché ", " fois", "hache"),
    ("le lien révoqué répond ", "", "revoque"),
    ("le lien expiré répond ", "", "expire"),
    ("le lien du fichier supprimé répond ", "", "supprime"),
    ("le jeton inventé répond ", "", "invente"),
    (
        "ces réponses ne disent rien du fichier ",
        " fois",
        "muettes",
    ),
    ("le brouillon est rétabli ", " fois", "brouillon"),
    (
        "l’envoi accepté garde son reçu sans repartir ",
        " fois",
        "recu",
    ),
    ("l’expéditeur refusé le reste ", " fois", "refuse"),
    ("le fil en pile y reste ", " fois", "pile"),
    (
        "le fichier restauré se télécharge à l’identique ",
        " fois",
        "fichier",
    ),
    ("le lien valable s’ouvre encore ", " fois", "lien"),
    ("le lien révoqué reste inutilisable ", " fois", "revoque"),
    (
        "la base migrée atteint le schéma courant ",
        " fois",
        "schema",
    ),
    ("la base migrée garde ", " brouillon", "brouillons"),
    ("la base migrée garde ", " expéditeur refusé", "refus"),
    ("la base migrée garde ", " envoi accepté", "envois"),
    ("la base migrée garde ", " fil en pile", "piles"),
    (
        "la restauration est refusée en nommant les deux schémas ",
        " fois",
        "refuse",
    ),
    ("l’instance vierge reste vide ", " fois", "intacte"),
    ("la liste du second compte répond ", "", "liste"),
    ("la lettre du second compte répond ", "", "message"),
    ("la pièce du second compte répond ", "", "piece"),
    ("l’original EML du second compte répond ", "", "eml"),
    (
        "la recherche trouve ",
        " lettre du second compte",
        "recherche",
    ),
    ("la recherche du second compte répond ", "", "recherche"),
    (
        "le lien profond vers un fil du second compte répond ",
        "",
        "lien",
    ),
    ("le flux d’événements du second compte répond ", "", "flux"),
    ("le brouillon du second compte répond ", "", "brouillon"),
    (
        "le partage d’un fichier du second compte répond ",
        "",
        "fichier",
    ),
    (
        "les règles de la boîte du second compte répondent ",
        "",
        "regle",
    ),
    (
        "le téléchargement d’un fichier du second compte répond ",
        "",
        "telechargement",
    ),
    (
        "la lettre du premier compte au même UID répond ",
        "",
        "propre",
    ),
    (
        "le flux du premier compte reçoit ",
        " événement",
        "notifications",
    ),
    (
        "le flux du second compte annonce sa lettre ",
        " fois",
        "annonce",
    ),
    (
        "la session du premier compte refuse de basculer sur la boîte du second avec le code ",
        "",
        "bascule",
    ),
    ("la déconnexion du second compte répond ", "", "sortie"),
    (
        "l’ancien cookie du second compte répond ensuite ",
        "",
        "deconnexion",
    ),
    (
        "la session du premier compte répond toujours ",
        "",
        "maintien",
    ),
    (
        "la lettre d’accueil du recyclage paraît ",
        " fois dans la Réception",
        "accueils",
    ),
    ("le menu du fil exclut ", " fil du recyclage", "exclusions"),
    (
        "la lettre d’accueil mène ",
        " fois au réglage du recyclage",
        "liens",
    ),
    (
        "une boîte neuve recycle son Flux après ",
        " jours",
        "defaut",
    ),
    (
        "régler le Flux annonce ",
        " fil recyclé aussitôt",
        "aussitot",
    ),
    (
        "la page du recyclage liste ",
        " réglages de contacts et de domaines",
        "regles",
    ),
    (
        "lue, la lettre d’accueil reste ",
        " fois dans la Réception",
        "restes",
    ),
    ("le compte mène ", " fois à la page du recyclage", "comptes"),
    (
        "la Corbeille de la messagerie reçoit ",
        " fils dépassés",
        "recycles",
    ),
    ("la Réception de la messagerie garde ", " lettres", "gardes"),
    (
        "l’annonce de classement paraît en haut de l’écran ",
        " fois",
        "classements",
    ),
    (
        "l’encart d’envoi paraît en haut de l’écran ",
        " fois",
        "envois",
    ),
    ("", " bulle chevauche la barre du haut", "chevauchements"),
    ("la barre d’envoi montre ", " commandes", "principales"),
    ("elle tient sur ", " ligne en bureau", "lignes"),
    ("« Plus d’options » réunit ", " commandes", "options"),
    (
        "la flèche d’Envoyer ouvre la programmation ",
        " fois",
        "programmations",
    ),
    (
        "« Cc/Cci » ouvre les copies ",
        " fois, le focus sur Cc",
        "copies",
    ),
    ("« A » montre la mise en forme ", " fois", "mises"),
    (
        "",
        " élément de la rédaction déborde sur téléphone",
        "debordements",
    ),
    (
        "« Va remonter » liste ",
        " lettre envoyée depuis la flèche d’Envoyer",
        "a_venir",
    ),
    ("la Réception montre ", " fil remonté à sa date", "remontes"),
    (
        "le fil remonté s’ouvre ",
        " fois depuis la Réception",
        "ouvrables",
    ),
    ("« Retirer » ôte ", " fil remonté", "retraits"),
    ("une réponse annule ", " remontée", "annulees"),
    ("la Réception propose le guide ", " fois", "invitations"),
    ("le guide présente ", " destinations", "destinations"),
    ("le guide distingue ", " manières de classer", "manieres"),
    ("il affiche ", " messages fictifs", "exemples"),
    (
        "« Nouveaux expéditeurs » propose le guide ",
        " fois",
        "relances",
    ),
    (
        "après rechargement la Réception propose le guide ",
        " fois",
        "restes",
    ),
    ("la page des nouveaux expéditeurs en montre ", "", "lignes"),
    (
        "en bureau, ",
        " lignes d’expéditeurs tiennent sur 100 pixels de haut",
        "compactes",
    ),
    (
        "en 390 × 844, ",
        " lignes d’expéditeurs tiennent sur 150 pixels de haut",
        "mobiles",
    ),
    (
        "la page des nouveaux expéditeurs déborde ",
        " fois",
        "debordements",
    ),
    (
        "un clic sur la lettre en déplie ",
        " sous sa ligne",
        "apercus",
    ),
    (
        "l’aperçu propose ",
        " actions pour accepter puis répondre ou marquer comme lu",
        "actions",
    ),
    (
        "annuler le vidage laisse ",
        " expéditeurs en attente",
        "conserves",
    ),
    ("l’aperçu contacte ", " images distantes", "distantes"),
    ("après l’aperçu, ", " lettre reste non lue", "non_lues"),
    ("un second clic replie ", " lettre", "repliees"),
    (
        "« Oui » accepte ",
        " expéditeur vers la Réception",
        "reception",
    ),
    (
        "la flèche de « Oui » accepte ",
        " expéditeur vers le Flux",
        "flux",
    ),
    ("« Non » refuse ", " expéditeur", "refuses"),
    (
        "« Terminé », au clavier, rend la liste d’origine ",
        " fois",
        "clavier",
    ),
    (
        "« Terminé », après une arrivée directe, rend la Réception ",
        " fois",
        "directs",
    ),
    (
        "le dernier expéditeur trié rend la Réception ",
        " fois",
        "retours",
    ),
    ("la Réception annonce ", " fois le tri terminé", "annonces"),
    (
        "la présentation du Flux compte ",
        " cartes",
        "presentations",
    ),
    ("le Flux déplie ", " lettres", "depliees"),
    ("les cartes du Flux disent ", " fois lu ou non lu", "etats"),
    ("le Flux contacte ", " images distantes", "distantes"),
    ("« Voir plus… » agrandit ", " lettre", "plus"),
    (
        "la marque des nouveautés du Flux paraît ",
        " fois",
        "marques",
    ),
    ("", " lettre précède la ligne des anciennes", "nouvelles"),
    ("le menu d’une carte met ", " lettre de côté", "cote"),
    ("le menu d’une carte supprime ", " lettre", "supprimees"),
    ("F transfère ", " lettre du Flux", "transferts"),
    (
        "le menu d’une carte change ",
        " fois la destination des prochaines lettres",
        "prochaines",
    ),
    ("le Flux en 390 × 844 déborde ", " fois", "debordements"),
    (
        "la lecture du Flux marque ",
        " lettres lues dans la messagerie",
        "lues",
    ),
    (
        "la Réception du menu garde la boîte choisie ",
        " fois",
        "gardees",
    ),
    ("le Flux garde la boîte choisie ", " fois", "flux"),
    (
        "« Revenir à toutes les boîtes » rend la Réception réunie ",
        " fois",
        "toutes",
    ),
    (
        "le Flux réuni étiquette les lettres de ",
        " boîtes",
        "boites_flux",
    ),
    (
        "les Justificatifs réunis étiquettent les lettres de ",
        " boîtes",
        "boites_justificatifs",
    ),
    (
        "le menu de mon avatar propose ",
        " adresses liées",
        "adresses",
    ),
    (
        "choisir une adresse depuis mon avatar filtre ",
        " fois les Justificatifs",
        "filtres",
    ),
    (
        "choisir Toutes les boîtes depuis mon avatar réunit les Justificatifs de ",
        " boîtes",
        "reunies",
    ),
];
