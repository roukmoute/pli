Feature: Trouver toutes les lettres qui contiennent le mot cherché

  Scenario Outline: L’index cherche les extraits, et la messagerie complète d’office
    Given le profil du banc est en service
    When je cherche un mot que trois lettres jamais lues contiennent
    Then l’index seul trouve <index> lettres par leur objet ou leur extrait
    And la page de résultats en montre <trouvees> une fois complétée par la messagerie

    Examples:
      | index | trouvees |
      | 2     | 3        |
