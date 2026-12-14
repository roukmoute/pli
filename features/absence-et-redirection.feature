Feature: Régler l’absence et la redirection
  Infomaniak répond pendant l’absence et redirige le courrier reçu, même navigateur fermé.
  Pli règle les deux par l’API de la boîte, avec le jeton confié depuis l’écran Règles, puis
  affiche le réglage que l’hébergeur a relu. L’API ne garde aucun fuseau : la période
  s’enregistre en instants, que l’écran écrit dans le fuseau choisi. Les deux fonctions
  restent indépendantes, et un droit manquant nomme le réglage concerné et le droit requis.

  Scenario Outline: Définir une absence avec sa période et son fuseau
    Given le profil du banc est en service
    When je confie mon jeton d’API, puis définis une absence du 4 au 8 janvier 2027 à l’heure de New York
    Then l’écran montre la réponse relue chez l’hébergeur <relue> fois
    And la période relue commence et finit aux instants de New York <instants> fois
    And l’écran écrit la période à l’heure de New York <fuseau> fois
    And après l’arrêt, l’hébergeur ne garde aucune réponse active <arretee> fois

    Examples:
      | relue | instants | fuseau | arretee |
      | 1     | 1        | 1      | 1       |

  Scenario Outline: Configurer une redirection affiche sa cible et la conservation de copie
    Given le profil du banc est en service
    When je confie mon jeton d’API, puis redirige le courrier reçu vers deux adresses sans en garder de copie
    Then l’écran montre <cibles> adresses de destination relues chez l’hébergeur
    And l’écran dit qu’aucune copie ne reste dans la boîte <copie> fois
    And l’hébergeur redirige sans copie vers les adresses saisies <hebergeur> fois

    Examples:
      | cibles | copie | hebergeur |
      | 2      | 1     | 1         |

  Scenario Outline: Un droit manquant nomme le réglage et le droit requis, sans gêner l’autre fonction
    Given le profil du banc est en service
    When l’hébergeur retire le droit des répondeurs, puis je tente d’activer une absence et règle une redirection
    Then la section de la réponse nomme le droit « Gérer les répondeurs » <droit> fois
    And la redirection réglée malgré ce refus est relue chez l’hébergeur <redirection> fois
    And l’hébergeur ne garde aucune réponse active <aucune> fois

    Examples:
      | droit | redirection | aucune |
      | 1     | 1           | 1      |
