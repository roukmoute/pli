Feature: Ouvrir une page de compte depuis l’avatar

  Scenario Outline: L’avatar mène à « Comptes et réglages » au lieu d’un menu déroulant
    Given le profil du banc est en service
    When je clique sur l’avatar puis je parcours la page de compte
    Then l’avatar ouvre la page de compte <pages> fois
    And la page de compte montre <boites> boîte
    And la page de compte propose <rubriques> rubriques
    And <icones> rubriques portent leur icône
    And la page de compte propose <sorties> fois de se déconnecter
    And une rubrique s’ouvre au clavier <clavier> fois
    And Retour rend la Réception <retours> fois

    Examples:
      | pages | boites | rubriques | icones | sorties | clavier | retours |
      | 1     | 1      | 5         | 5      | 1       | 1       | 1       |
