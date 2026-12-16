Feature: Garder la sélection au retour d’un fil ouvert par erreur

  Scenario Outline: Deux fils cochés le restent après un fil ouvert par erreur
    Given le profil du banc est en service
    When je coche deux fils de la Réception réunie puis ouvre un fil par erreur et reviens
    Then la Réception réunie montre <avant> fils cochés avant le faux pas
    And le bouton précédent du navigateur en retrouve <precedente> cochés
    And le bouton Retour du fil en retrouve <retour> cochés
    And le retour d’un fil de l’autre boîte en retrouve <autreBoite> cochés
    And une action groupée en laisse <apres> cochés

    Examples:
      | avant | precedente | retour | autreBoite | apres |
      | 2     | 2          | 2      | 2          | 0     |
