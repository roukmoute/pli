Feature: Gérer « Mes fichiers » et leur quota
  Chaque boîte garde des fichiers sur le serveur, rangés dans des dossiers, sous un quota
  qu’ils partagent avec les pièces de ses brouillons. Une pièce reçue s’y conserve, et un
  brouillon joint une copie figée d’un fichier : renommer ou supprimer l’original ne
  change plus la pièce.

  Scenario Outline: Importer, ranger, télécharger puis supprimer un fichier
    Given le profil du banc est en service
    When j’importe un fichier dans Mes fichiers, le renomme, le range dans un dossier, le télécharge puis le supprime
    Then après l’import, l’espace utilisé est de <importe> octets
    And le fichier renommé paraît dans son dossier <range> fois
    And le fichier téléchargé a le contenu importé <identique> fois
    And après la suppression, l’espace utilisé est de <apres> octets

    Examples:
      | importe | range | identique | apres |
      | 2048    | 1     | 1         | 0     |

  Scenario Outline: Joindre une copie figée d’une pièce reçue
    Given le profil du banc est en service
    When je conserve une pièce reçue dans Mes fichiers, la joins à un nouveau message, renomme puis supprime l’original et envoie le message
    Then le correspondant reçoit <recues> lettre de Mes fichiers
    And la pièce reçue par le correspondant a le contenu d’origine <identique> fois
    And le menu permet d’ouvrir la copie PDF par <acces> accès distincts

    Examples:
      | recues | identique | acces |
      | 1      | 1         | 2     |

  Scenario Outline: Garder le brouillon quand une pièce dépasse le quota
    Given le profil du banc est en service
    When je remplis presque Mes fichiers puis joins à un brouillon une pièce qui dépasse le quota
    Then la rédaction dit l’espace nécessaire et l’espace libre <dit> fois
    And le brouillon garde son objet et son texte <garde> fois
    And le brouillon relu compte <pieces> pièce jointe

    Examples:
      | dit | garde | pieces |
      | 1   | 1     | 0      |

  Scenario Outline: Tenir les fichiers d’une boîte hors de portée d’une autre
    Given le profil du banc est en service
    When une boîte importe un fichier qu’une autre boîte tente de lire, renommer et supprimer
    Then l’autre boîte essuie <refus> refus
    And le fichier reste intact et invisible de l’autre boîte <intact> fois

    Examples:
      | refus | intact |
      | 3     | 1      |
