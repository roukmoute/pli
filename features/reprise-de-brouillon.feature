Feature: Retrouver sa rédaction après une coupure

  Scenario Outline: Reprendre son texte et conserver deux rédactions concurrentes
    Given le profil du banc est en service
    When je recharge ma rédaction, écris hors ligne, la réduis et la modifie dans deux onglets
    Then le rechargement immédiat retrouve <recharges> texte saisi
    And la messagerie reçoit <horsligne> dernière version après la coupure
    And après lecture d’un autre fil je reprends <curseurs> sélection au même endroit
    And les deux onglets conservent <versions> textes distincts dans la messagerie
    And la liste des brouillons identifie <conflits> version en conflit

    Examples:
      | recharges | horsligne | curseurs | versions | conflits |
      | 1         | 1         | 1        | 2        | 1        |
