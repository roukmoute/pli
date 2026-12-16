Feature: Repérer Pli parmi les onglets du navigateur

  Scenario Outline: La page déclare ses icônes et le webmail les sert
    Given le profil du banc est en service
    When je relève les icônes que déclare la page de Réception
    Then la page déclare <icones> icônes
    And la page déclare <manifestes> manifeste
    And le webmail sert <servis> de ces fichiers avec leur type
    And le manifeste annonce <tailles> tailles d’icône conformes

    Examples:
      | icones | manifestes | servis | tailles |
      | 3      | 1          | 4      | 2       |
