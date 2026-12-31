Feature: Conserver des extraits de courrier

  Scenario Outline: Retrouver la deuxième lettre d’un fil grâce à un clip
    Given le profil du banc est en service
    When je garde un passage de la deuxième lettre, ouvre son clip et retire cet extrait
    Then je vois <confirmations> confirmation de sauvegarde du clip
    And je retrouve <extraits> extrait surligné après rechargement
    And le clip ouvre <sources> fois la lettre choisie dans le fil
    And il reste <restants> clip après le retrait
    And le fil conserve ses <lettres> lettres

    Examples:
      | confirmations | extraits | sources | restants | lettres |
      | 1             | 1        | 1       | 0        | 3       |
