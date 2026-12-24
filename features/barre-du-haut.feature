Feature: Garder la barre du haut près du contenu

  Scenario Outline: Sur un grand écran, le menu Pli reste au centre, entre la recherche et le compte
    Given le profil du banc est en service
    When je mesure la barre du haut sur deux grands écrans
    Then la barre garde ses commandes près du contenu <resserrees> fois
    And l’adresse du compte prend de la place à l’écran <adresses> fois

    Examples:
      | resserrees | adresses |
      | 2          | 0        |
