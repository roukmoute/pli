Feature: Installer Pli et inviter une autre personne

  Scenario Outline: La première personne invite une seconde boîte sans la rattacher
    Given Alice installe Pli en indiquant les serveurs de réception et d’envoi
    When Alice invite Bob qui configure sa propre boîte
    Then Bob retrouve uniquement la boîte <adresse>
    And Bob tente une autre invitation
    And le service répond avec le code <refus>
    When je relance le service et ouvre à nouveau le premier assistant
    Then le service répond avec le code <fermeture>

    Examples:
      | adresse          | refus | fermeture |
      | bob@recette.test | 403   | 403       |
