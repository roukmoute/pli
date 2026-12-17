Feature: Revenir à la Réception après les nouveaux expéditeurs

  Scenario Outline: « Terminé » et le dernier tri rendent la Réception
    Given le profil du banc est en service
    When je quitte puis termine les nouveaux expéditeurs d’une boîte neuve
    Then « Terminé », au clavier, rend la liste d’origine <clavier> fois
    And « Terminé », après une arrivée directe, rend la Réception <directs> fois
    And le dernier expéditeur trié rend la Réception <retours> fois
    And la Réception annonce <annonces> fois le tri terminé

    Examples:
      | clavier | directs | retours | annonces |
      | 1       | 1       | 1       | 1        |
