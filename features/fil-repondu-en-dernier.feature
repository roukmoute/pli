Feature: Ranger le fil auquel j’ai répondu en dernier

  Scenario Outline: Ma réponse vaut lecture des lettres reçues avant elle
    Given le profil du banc est en service
    When je retrouve dans le navigateur un fil auquel j’ai répondu après une lettre restée non lue
    Then le fil répondu figure <nouveaux> fois parmi les Nouveaux
    And le fil répondu occupe le rang <vus> des Déjà vus
    And sa ligne porte le jour <jour> de ma réponse
    And marqué non lu, il revient au rang <retour> des Nouveaux

    Examples:
      | nouveaux | vus | jour | retour |
      | 0        | 1   | 5    | 1      |
