Feature: Ouvrir une page de compte depuis l’avatar

  Scenario Outline: L’avatar ouvre les boîtes, leurs réglages et la déconnexion
    Given le profil du banc est en service
    When je clique sur l’avatar puis je parcours la page de compte
    Then l’avatar ouvre la page de compte <pages> fois
    And la page de compte montre <boites> boîte avec son avatar et son nom au-dessus de son adresse
    And la page de compte propose <rubriques> rubriques
    And <icones> rubriques portent leur icône
    And la page de compte propose <sorties> fois de se déconnecter à part sous les rubriques
    And une rubrique s’ouvre au clavier <clavier> fois
    And Retour rend la Réception <retours> fois

    Examples:
      | pages | boites | rubriques | icones | sorties | clavier | retours |
      | 1     | 1      | 5         | 5      | 1       | 1       | 1       |
