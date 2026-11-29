Feature: Agir sur le message choisi dans une conversation

  Scenario Outline: Examiner et transférer la première lettre sans la marquer lue
    Given le profil du banc est en service
    When je consulte les en-têtes, télécharge, imprime et transfère une ancienne lettre dans le navigateur
    Then le téléchargement reproduit <originaux> original octet pour octet
    And le brouillon contient <copies> lettre d’origine lisible
    And les actions sur l’original marquent <marques> lettre lue

    Examples:
      | originaux | copies | marques |
      | 1         | 1      | 0       |
