Feature: Travailler au clavier et au lecteur d’écran

  Scenario Outline: Lire, répondre et revenir aux résultats au clavier seul, puis refermer chaque surimpression par Échap
    Given le profil du banc est en service
    When je travaille au clavier seul, de la connexion au retour aux résultats, puis ouvre et referme chaque surimpression
    Then le parcours au clavier seul aboutit <parcours> fois
    And taper « réunion » dans le corps saisit le mot entier <reunion> fois
    And les lettres S et R tapées dans les champs y restent <lettres> fois
    And Échap ferme la surimpression et rend le focus à son déclencheur <surimpressions> fois

    Examples:
      | parcours | reunion | lettres | surimpressions |
      | 1        | 1       | 9       | 6              |
