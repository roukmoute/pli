Feature: Agir sur les fils trouvés

  Scenario Outline: Sélectionner une plage puis tous les résultats de deux boîtes réunies sans parcourir la suite
    Given le profil du banc est en service
    When je coche trois bulletins puis je marque tous les résultats de la recherche comme non lus
    Then la plage de résultats contient <plage> fils cochés
    And la recherche montre <affiches> fils au moment de la commande
    And après réouverture de la recherche je retrouve <traites> bulletins non lus

    Examples:
      | plage | affiches | traites |
      | 3     | 30       | 38      |
