Feature: Lire le Flux comme un fil d’actualité, comme HEY

  Scenario Outline: Une première visite, puis une nouvelle lettre et les gestes d’une carte
    Given le profil du banc est en service
    When je lis le Flux d’une boîte neuve, puis j’y reviens après une nouvelle lettre
    Then la présentation du Flux compte <presentations> cartes
    And le Flux déplie <depliees> lettres
    And les cartes du Flux disent <etats> fois lu ou non lu
    And le Flux contacte <distantes> images distantes
    And « Voir plus… » agrandit <plus> lettre
    And la marque des nouveautés du Flux paraît <marques> fois
    And <nouvelles> lettre précède la ligne des anciennes
    And le menu d’une carte met <cote> lettre de côté
    And le menu d’une carte supprime <supprimees> lettre
    And F transfère <transferts> lettre du Flux
    And le menu d’une carte change <prochaines> fois la destination des prochaines lettres
    And le Flux en 390 × 844 déborde <debordements> fois
    And la lecture du Flux marque <lues> lettres lues dans la messagerie

    Examples:
      | presentations | depliees | etats | distantes | plus | marques | nouvelles | cote | supprimees | transferts | prochaines | debordements | lues |
      | 3             | 2        | 0     | 0         | 1    | 1       | 1         | 1    | 1          | 1          | 1          | 0            | 0    |
