Feature: Trouver toutes les lettres qui contiennent le mot cherché

  Scenario Outline: L’index cherche les extraits, et la messagerie complète d’office
    Given le profil du banc est en service
    When je cherche un mot que trois lettres jamais lues contiennent
    Then l’index seul trouve <index> lettres par leur objet ou leur extrait
    And la page de résultats en montre <trouvees> une fois complétée par la messagerie
    And le mot apparaît en surbrillance dans <passages> résultats avant toute ouverture
    And la messagerie signale <distantes> lettre trouvée hors de l’extrait
    And chercher le nom de l’expéditeur propose <personnes> correspondant
    And choisir ce correspondant applique <expediteurs> filtre d’expéditeur

    Examples:
      | index | trouvees | passages | distantes | personnes | expediteurs |
      | 2     | 3        | 3        | 1         | 1         | 1           |
