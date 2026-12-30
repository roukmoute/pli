Feature: Découvrir Pli à la première connexion

  Scenario Outline: La lettre ouvre la série de conseils une seule fois
    Given Alice installe Pli en indiquant les serveurs de réception et d’envoi
    When j’accepte la lettre de bienvenue de Pli
    Then je retrouve les lettres de Pli <debut>
    When je lis la lettre de bienvenue de Pli
    Then je retrouve les lettres de Pli <suite>
    When je lis la lettre de bienvenue de Pli
    Then je retrouve les lettres de Pli <suite>

    Examples:
      | debut     | suite                                                    |
      | bienvenue | bienvenue boites navigation tri suivi correspondants      |

  Scenario Outline: Passer la visite laisse la boîte tranquille
    Given Alice installe Pli en indiquant les serveurs de réception et d’envoi
    When je passe la visite de Pli
    Then je retrouve les lettres de Pli <lettres>

    Examples:
      | lettres |
      | aucune  |
