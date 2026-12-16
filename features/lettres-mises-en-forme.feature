Feature: Afficher les lettres HTML avec leur mise en forme

  Scenario Outline: Une lettre commerciale garde ses styles, et ses images tiennent dans le cadre
    Given le profil du banc est en service
    When j’ouvre une lettre commerciale mise en forme puis j’affiche ses images
    Then la feuille de style de la lettre s’applique <styles> fois
    And le titre du document s’affiche <titres> fois
    And la lettre contacte <avant> images distantes avant mon choix
    And le logo prend la largeur de <largeur> pixels
    And le logo prend la hauteur de <hauteur> pixels
    And la bannière garde un rapport de <rapport> pour 1
    And la bannière déborde du cadre <debordements> fois

    Examples:
      | styles | titres | avant | largeur | hauteur | rapport | debordements |
      | 1      | 0      | 0     | 150     | 50      | 5       | 0            |
