Feature: Afficher les annonces en haut de l’écran, comme HEY

  Scenario Outline: L’annonce d’un classement et l’encart d’un envoi paraissent en bulle, sous la barre du haut
    Given le profil du banc est en service
    When je classe un fil puis j’envoie une lettre, en bureau et sur téléphone
    Then l’annonce de classement paraît en haut de l’écran <classements> fois
    And l’encart d’envoi paraît en haut de l’écran <envois> fois
    And <chevauchements> bulle chevauche la barre du haut

    Examples:
      | classements | envois | chevauchements |
      | 2           | 2      | 0              |
