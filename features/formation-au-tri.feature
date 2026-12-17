Feature: Apprendre à trier son courrier, comme la formation de HEY

  Scenario Outline: Trois lettres d’exemple, puis les deux manières de classer
    Given le profil du banc est en service
    When je suis la formation au tri d’une boîte neuve
    Then la Réception invite à la formation <invitations> fois
    And la formation reçoit <justes> bonnes réponses
    And elle récapitule <manieres> manières de classer
    And terminée, l’invitation revient <restes> fois
    And « Nouveaux expéditeurs » relance la formation <relances> fois

    Examples:
      | invitations | justes | manieres | restes | relances |
      | 1           | 3      | 2        | 0      | 1        |
