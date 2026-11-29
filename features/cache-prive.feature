Feature: Retrouver son courrier sur un appareil de confiance

  Scenario Outline: Reprendre sa lecture puis appliquer le refus décidé sur un autre appareil
    Given le profil du banc est en service
    When je rouvre la liste et le fil en cache puis refuse un expéditeur depuis un autre appareil
    Then le cache restitue <chaudes> vues avant la réponse de l’API
    And la reconnexion affiche <anciennes> fois la ligne de l’expéditeur refusé
    And l’appareil sans consentement crée <partages> base locale

    Examples:
      | chaudes | anciennes | partages |
      | 2       | 0         | 0        |
