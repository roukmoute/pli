Feature: Parcourir une conversation au clavier

  Scenario Outline: Ouvrir, déplier et revenir au clavier, puis voir revenir un fil qui reçoit une réponse
    Given le profil du banc est en service
    When je lis au clavier le seul fil non lu, une conversation de trois lettres, puis des réponses y arrivent
    Then Entrée ouvre le fil de la ligne au focus <entree> fois
    And les flèches mènent du dernier en-tête au premier <fleches> fois
    And Entrée déplie la lettre dont l’en-tête a le focus <deplie> fois
    And déplier cette lettre antérieure déplace son en-tête de <saut> pixel
    And Retour place le focus sur la ligne venue à la place du fil lu <voisin> fois
    And accepter la réponse d’une expéditrice jamais admise ramène le fil lu en tête des Nouveaux <admise> fois
    And liste ouverte, une réponse admise ramène le fil lu en tête des Nouveaux <nouveaux> fois

    Examples:
      | entree | fleches | deplie | saut | voisin | admise | nouveaux |
      | 1      | 1       | 1      | 0    | 1      | 1      | 1        |
