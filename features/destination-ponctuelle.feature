Feature: Classer un message sans changer la règle de son expéditeur

  Scenario Outline: Classer un seul reçu puis changer la règle de sa caisse
    Given le profil du banc est en service
    When je classe un reçu puis j’étends ce choix à sa caisse dans le navigateur
    Then le reçu classé quitte <immediats> ligne des Justificatifs avant toute réponse
    And la Réception compte après ce geste <classes> reçu de la caisse
    And le reçu suivant de la caisse arrive <suivants> fois aux Justificatifs
    And le choix pour les prochains messages modifie <regles> décision de tri
    And la Réception compte après ce choix <reception> reçus de la caisse
    And la messagerie garde <lettres> lettres dans sa boîte de réception

    Examples:
      | immediats | classes | suivants | regles | reception | lettres |
      | 1         | 1       | 1        | 1      | 3         | 4       |
