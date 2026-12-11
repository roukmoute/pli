Feature: Mesurer les budgets de latence

  Scenario Outline: Rédiger le rapport des budgets et annoncer le temps du serveur
    Given le profil du banc est en service
    When je rédige le rapport d’un jeu de traces de mesure
    Then le rapport décrit <parcours> parcours avec médiane, p95, erreurs et conditions
    And il dit <atteints> budget atteint
    And il explique <manques> budget manqué par sa cause probable
    And il mesure à part <sans_budget> parcours sans budget
    And il sépare navigateur, serveur et réseau pour <separes> parcours
    And le serveur en service annonce <annonce> fois son temps de traitement

    Examples:
      | parcours | atteints | manques | sans_budget | separes | annonce |
      | 3        | 1        | 1       | 1           | 3       | 1       |
