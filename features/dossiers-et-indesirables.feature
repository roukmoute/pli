Feature: Organiser les dossiers et traiter les indésirables

  Scenario Outline: Créer, renommer, masquer puis réafficher un dossier
    Given le profil du banc est en service
    When j’organise les dossiers depuis le menu dans le navigateur
    Then le sélecteur propose <renommes> fois le sous-dossier renommé sans rechargement
    And le dossier masqué garde <masques> entrée dans le menu et le sélecteur
    And le dossier réaffiché retrouve <reaffiches> entrées dans le menu et le sélecteur

    Examples:
      | renommes | masques | reaffiches |
      | 1        | 0       | 2          |

  Scenario Outline: Déplacer vers Indésirables, en sortir, puis refuser un expéditeur
    Given le profil du banc est en service
    When je déplace vers Indésirables puis refuse un expéditeur dans le navigateur
    Then le déplacement vers Indésirables laisse <laisses> fil en Réception
    And les Indésirables comptent alors <indesirables> fils
    And le déplacement vers Indésirables crée <decisions> décision de tri
    And la sortie des Indésirables porte Réception à <revenus> fils
    And les Indésirables gardent ensuite <restants> fil
    And le refus d’un expéditeur déplace <refusees> lettre vers Indésirables

    Examples:
      | laisses | indesirables | decisions | revenus | restants | refusees |
      | 1       | 2            | 0         | 2       | 1        | 0        |
