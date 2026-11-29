Feature: Suivre sa boîte en direct

  Scenario Outline: Voir les arrivées dans trois onglets de la même session
    Given le profil du banc est en service
    When je reçois le courrier de deux expéditeurs dans trois onglets ouverts
    Then les trois onglets partagent <connexions> connexion de notification
    And le courrier admis apparaît dans <onglets> onglets
    And le nouvel expéditeur ajoute <attente> adresse au tri

    Examples:
      | connexions | onglets | attente |
      | 1          | 3       | 1       |
