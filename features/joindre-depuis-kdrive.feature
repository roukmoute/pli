Feature: Joindre un fichier d’un service connecté
  Une boîte lie son kDrive par un jeton d’API, puis joint à un message une copie figée d’un
  de ses fichiers. Révoquer l’accès empêche toute nouvelle sélection sans toucher au
  brouillon ouvert. Une panne de kDrive ne gêne que sa commande. La liaison d’une boîte ne
  sert jamais à une autre, et une intégration que l’administration désactive disparaît de
  la rédaction.

  Scenario Outline: Autoriser kDrive pour une boîte, puis joindre un de ses fichiers à un message
    Given le profil du banc est en service
    When je lie mon kDrive dans les Réglages, puis joins un de ses fichiers à un nouveau message et l’envoie
    Then les Réglages montrent le kDrive lié et ses autorisations <lie> fois
    And le correspondant reçoit <recues> lettre avec la pièce de kDrive
    And la pièce reçue a le contenu du fichier de kDrive <identique> fois

    Examples:
      | lie | recues | identique |
      | 1   | 1      | 1         |

  Scenario Outline: Révoquer l’accès empêche toute nouvelle sélection et préserve le brouillon ouvert
    Given le profil du banc est en service
    When je joins un fichier de kDrive à un brouillon, puis Infomaniak révoque l’accès et je rouvre le sélecteur
    Then le sélecteur dit que l’accès est révoqué <revoque> fois
    And le sélecteur ne propose plus aucun fichier <vide> fois
    And le brouillon garde son objet, son texte et <pieces> pièce jointe
    And les Réglages disent que l’accès est révoqué <reglages> fois

    Examples:
      | revoque | vide | pieces | reglages |
      | 1       | 1    | 1      | 1        |

  Scenario Outline: Une panne de kDrive ne gêne que sa commande
    Given le profil du banc est en service
    When kDrive tombe en panne, puis je lis un message, rédige un nouveau message et ouvre le sélecteur de kDrive
    Then la lecture du message reste possible <lecture> fois
    And la rédaction enregistre le brouillon <redaction> fois
    And seul le sélecteur de kDrive signale la panne <panne> fois

    Examples:
      | lecture | redaction | panne |
      | 1       | 1         | 1     |

  Scenario Outline: La liaison d’une boîte ne sert pas à une autre, et l’administration peut retirer kDrive
    Given le profil du banc est en service
    When une boîte lie son kDrive, qu’une autre boîte tente d’utiliser, puis l’administration désactive kDrive
    Then l’autre boîte essuie <refus> refus sur kDrive
    And l’autre boîte ne voit aucun kDrive lié <aucun> fois
    And une fois kDrive désactivé, la rédaction ne le propose plus <absent> fois
    And une fois kDrive désactivé, le chargement initial ne lit plus kDrive <silence> fois

    Examples:
      | refus | aucun | absent | silence |
      | 2     | 1     | 1      | 1       |
