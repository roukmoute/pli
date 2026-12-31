Feature: Refaire la barre d’actions sous la lettre

  Scenario Outline: Une barre compacte sous la lettre, et le reste dans Plus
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
      | 5           | 5       | 4      | 7           | 1      | 1        |
