Feature: Refaire la barre d’actions sous la lettre

  Scenario Outline: Répondre plus tard et mettre de côté restent sous la lettre, sans bouton d’archivage
    Given le profil du banc est en service
    When j’ouvre une lettre et j’agis depuis la barre sous elle
    Then la barre sous la lettre montre <principales> commandes
    And <touches> commandes de la barre disent leur touche
    And le menu Plus présente <tuiles> actions en deux rangées de tuiles au-dessus des options du fil
    And le menu Plus propose <secondaires> commandes secondaires
    And Échap rend le focus à Plus <rendus> fois
    And marquée non lue, la lettre revient <nouveaux> fois dans Nouveaux

    Examples:
      | principales | touches | tuiles | secondaires | rendus | nouveaux |
      | 4           | 4       | 4      | 7           | 1      | 1        |
