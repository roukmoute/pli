Feature: Garder visible la barre d’actions de la sélection

  Scenario Outline: La barre distingue répondre plus tard, mettre de côté et marquer comme non lu
    Given le profil du banc est en service
    When je coche des fils d’une longue liste et j’agis depuis la barre de la sélection
    Then la barre de la sélection apparaît <apparitions> fois à la première coche
    And la barre propose <touches> actions avec leur touche
    And au bout de la liste, la barre reste dans l’écran <restees> fois
    And Maj+U fait passer <nouveaux> fils dans Nouveaux
    And fermer la barre décoche tout <fermees> fois

    Examples:
      | apparitions | touches | restees | nouveaux | fermees |
      | 1           | 6       | 1       | 2        | 1       |
