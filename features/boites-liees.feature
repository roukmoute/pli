Feature: Utiliser plusieurs boîtes de courrier

  Scenario Outline: Lire deux boîtes aux UID identiques puis en retirer une de Pli
    Given le profil du banc est en service
    When je rattache deux boîtes et je passe de la première à la seconde dans le navigateur
    Then après vérification et avant confirmation je garde <avant> boîte rattachée
    And le guide de changement de boîte montre <etiquettes> étiquettes colorées
    And je vois <listes> réceptions indépendantes
    And le direct annonce <evenements> comptes distincts
    And je retrouve <brouillons> brouillons distincts dans leur boîte
    And la lecture sous la mauvaise boîte répond <refus> au navigateur
    And je retrouve <retours> points de lecture après le changement de boîte
    And le destinataire reçoit <envoi> lettre signée par la seconde boîte
    And après le retrait il reste <restantes> boîte rattachée
    And le navigateur garde <caches> entrées en cache pour la boîte retirée
    And la boîte retirée possède encore <lettres> lettre originale chez son hébergeur

    Examples:
      | avant | etiquettes | listes | evenements | brouillons | refus | retours | envoi | restantes | caches | lettres |
      | 1     | 2          | 2      | 2          | 2          | 404   | 2       | 1     | 1         | 0      | 1       |
