Feature: Gérer les règles de tri chez l’hébergeur
  Infomaniak applique les règles de tri à la réception, même navigateur fermé. Pli les gère
  par l’API des filtres de la boîte, avec le jeton d’API que l’utilisatrice lui confie, et
  montre toujours l’état relu chez l’hébergeur.

  Scenario Outline: Créer, réordonner et désactiver des règles, puis essuyer un refus de droits
    Given le profil du banc est en service
    When je confie mon jeton d’API puis crée, réordonne et désactive deux règles depuis l’écran Règles
    Then l’écran explique où renseigner le jeton absent <explique> fois
    And l’écran montre <regles> règles dans l’ordre de l’hébergeur
    And l’ordre relu chez l’hébergeur suit le réordonnancement <ordre> fois
    And l’écran et l’hébergeur montrent la même règle désactivée <desactivee> fois
    And un refus de droits nomme le droit à demander <droit> fois
    And après le refus, l’écran montre les <relues> règles relues chez l’hébergeur
    And à la réouverture, l’ordre et l’état des règles concordent avec l’hébergeur <reouverture> fois
    And le jeton d’API en clair dans les fichiers de la boîte est <base>
    And le jeton d’API dans le journal est <journal>

    Examples:
      | explique | regles | ordre | desactivee | droit | relues | reouverture | base   | journal |
      | 1        | 2      | 1     | 1          | 1     | 3      | 1           | absent | absent  |

  Scenario Outline: Un message classé par une règle garde son dossier et évite le Screener
    Given le profil du banc est en service
    When une règle de l’hébergeur a classé dans un dossier le message d’un nouvel expéditeur, et un autre arrive en Réception
    Then le dossier choisi par la règle montre le message classé <classe> fois
    And le Screener attend <attente> expéditeur
    And le message classé attend au Screener <classe_attente> fois

    Examples:
      | classe | attente | classe_attente |
      | 1      | 1       | 0              |
