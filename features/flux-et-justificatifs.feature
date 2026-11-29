Feature: Lire le Flux et retrouver un justificatif

  Scenario Outline: Lire une infolettre dans le Flux et retrouver ses reçus
    Given le profil du banc est en service
    When je lis le Flux puis les Justificatifs dans le navigateur
    Then le Flux montre <cartes> carte de lecture
    And la carte affiche <apercus> aperçu de sa lettre
    And lire cet aperçu marque <lus> lettre comme lue dans la messagerie
    And la carte rejoint <rejoints> fois sa lettre dans son fil
    And les Justificatifs listent <recus> reçus du plus récent au plus ancien

    Examples:
      | cartes | apercus | lus | rejoints | recus |
      | 1      | 1       | 0   | 1        | 2     |
