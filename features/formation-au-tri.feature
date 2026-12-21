Feature: Découvrir le tri sans courrier fictif

  Scenario Outline: Comprendre les destinations puis ouvrir le tri des expéditeurs
    Given le profil du banc est en service
    When je consulte le guide du tri dans une nouvelle boîte
    Then la Réception propose le guide <invitations> fois
    And le guide présente <destinations> destinations
    And le guide distingue <manieres> manières de classer
    And il affiche <exemples> messages fictifs
    And « Nouveaux expéditeurs » propose le guide <relances> fois
    And après rechargement la Réception propose le guide <restes> fois

    Examples:
      | invitations | destinations | manieres | exemples | relances | restes |
      | 1           | 3            | 2        | 0        | 1        | 0      |
