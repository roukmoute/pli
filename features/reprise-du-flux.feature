Feature: Rattraper une interruption du courrier en direct

  Scenario Outline: Rouvrir le flux sur deux onglets lorsque le journal a tourné
    Given le profil du banc est en service
    When je coupe les deux onglets puis retrouve les lettres arrivées pendant la coupure
    Then le rattrapage remet <onglets> onglets à la même révision
    And l’ancien journal provoque <instantane> reprise par instantané
    And une annonce dupliquée ajoute <doublons> fil en trop

    Examples:
      | onglets | instantane | doublons |
      | 2       | 1          | 0        |
