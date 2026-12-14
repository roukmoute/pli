Feature: Sauvegarder, restaurer et migrer le schéma
  L’hébergeur reste la référence des messages ; ce qui n’existe que dans Pli se sauvegarde à
  chaud : la base, par l’API de sauvegarde en ligne de SQLite, et les fichiers, avec un
  manifeste qui donne le schéma et l’empreinte de chaque fichier. La restauration demande
  une instance vierge, refuse un schéma plus récent que le programme et migre une base plus
  ancienne jusqu’au schéma courant.

  Scenario Outline: Restaurer une sauvegarde sur une instance vierge
    Given le profil du banc est en service
    When je prépare un brouillon, un envoi, des décisions de tri, une pile, un fichier et deux liens
    And je sauvegarde l’instance à chaud, la vide puis la restaure
    And je relis l’instance restaurée
    Then le brouillon est rétabli <brouillon> fois
    And l’envoi accepté garde son reçu sans repartir <recu> fois
    And l’expéditeur refusé le reste <refuse> fois
    And le fil en pile y reste <pile> fois
    And le fichier restauré se télécharge à l’identique <fichier> fois
    And le lien valable s’ouvre encore <lien> fois
    And le lien révoqué reste inutilisable <revoque> fois

    Examples:
      | brouillon | recu | refuse | pile | fichier | lien | revoque |
      | 1         | 1    | 1      | 1    | 1       | 1    | 1       |

  Scenario Outline: Migrer la base figée jusqu’au schéma courant
    Given le profil du banc est en service
    When je migre la base figée du schéma 35 jusqu’au schéma courant
    Then la base migrée atteint le schéma courant <schema> fois
    And la base migrée garde <brouillons> brouillon
    And la base migrée garde <refus> expéditeur refusé
    And la base migrée garde <envois> envoi accepté
    And la base migrée garde <piles> fil en pile

    Examples:
      | schema | brouillons | refus | envois | piles |
      | 1      | 1          | 1     | 1      | 1     |

  Scenario Outline: Refuser une sauvegarde d’un schéma plus récent que le programme
    Given le profil du banc est en service
    When je restaure, sur une instance vierge, une sauvegarde d’un schéma plus récent que le programme
    Then la restauration est refusée en nommant les deux schémas <refuse> fois
    And l’instance vierge reste vide <intacte> fois

    Examples:
      | refuse | intacte |
      | 1      | 1       |
