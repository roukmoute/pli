Feature: Refaire la rédaction et l’envoi comme HEY

  Scenario Outline: Une seule barre d’envoi, et le reste dans ses menus
    Given le profil du banc est en service
    When j’écris une lettre et je parcours la barre d’envoi, en bureau et sur téléphone
    Then la barre d’envoi montre <principales> commandes
    And elle tient sur <lignes> ligne en bureau
    And « Plus d’options » réunit <options> commandes
    And la flèche d’Envoyer ouvre la programmation <programmations> fois
    And « Cc/Cci » ouvre les copies <copies> fois, le focus sur Cc
    And « A » montre la mise en forme <mises> fois
    And <debordements> élément de la rédaction déborde sur téléphone

    Examples:
      | principales | lignes | options | programmations | copies | mises | debordements |
      | 6           | 1      | 6       | 1              | 1      | 1     | 0            |
