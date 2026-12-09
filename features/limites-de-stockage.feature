Feature: Gérer les limites de stockage et les reprises

  Scenario Outline: Un budget dépassé évince les lectures anciennes et garde le brouillon local
    Given le profil du banc est en service
    When je lis cinq lettres lourdes en gardant un brouillon sur l’appareil dans un budget réduit
    Then le cache garde <anciennes> des deux premières lectures
    And le cache garde <recentes> copie de la dernière lecture
    And l’appareil garde <brouillons> brouillon écrit avant ces lectures

    Examples:
      | anciennes | recentes | brouillons |
      | 0         | 1        | 1          |

  Scenario Outline: Un quota plein se signale sans perte de texte
    Given le profil du banc est en service
    When le stockage de l’appareil se remplit pendant que j’écris un message
    Then l’interface annonce <annonces> fois le stockage plein
    And la messagerie et l’éditeur gardent <textes> fois le texte complet

    Examples:
      | annonces | textes |
      | 1        | 1      |

  Scenario Outline: Une base effacée par le navigateur repart du serveur
    Given le profil du banc est en service
    When le navigateur efface la base locale entre deux ouvertures
    Then l’interface annonce <effacements> effacement des copies locales
    And la Réception relue depuis le serveur affiche <fils> fils
    And la page relue affiche <erreurs> alerte

    Examples:
      | effacements | fils | erreurs |
      | 1           | 6    | 0       |

  Scenario Outline: Un appareil partagé ne garde rien de personnel après la déconnexion
    Given le profil du banc est en service
    When j’écris un message sur un appareil partagé puis me déconnecte en l’enregistrant en ligne
    Then la connexion partagée pose <persistants> cookie durable
    And la déconnexion propose <propositions> fois d’enregistrer le brouillon
    And la messagerie garde <brouillons> brouillon enregistré avant la déconnexion
    And le navigateur garde <traces> trace personnelle après la déconnexion

    Examples:
      | persistants | propositions | brouillons | traces |
      | 0           | 1            | 1          | 0      |

  Scenario Outline: Hors ligne, une lettre jamais ouverte attend la reconnexion
    Given le profil du banc est en service
    When j’ouvre hors ligne une lettre jamais lue puis retrouve le réseau
    Then la lettre annonce <attentes> fois un contenu disponible à la reconnexion
    And la reconnexion affiche <contenus> contenu de la lettre

    Examples:
      | attentes | contenus |
      | 1        | 1        |

  Scenario Outline: En ligne, une lettre que la messagerie n’a pas livrée revient sans clic
    Given le profil du banc est en service
    When j’ouvre en ligne une lettre que la messagerie ne livre pas du premier coup
    Then la lettre annonce <attentes> fois un contenu disponible à la reconnexion
    And la lettre s’affiche après <lectures> lectures de son contenu, sans clic

    Examples:
      | attentes | lectures |
      | 1        | 2        |
