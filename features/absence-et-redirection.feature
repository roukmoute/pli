Feature: Régler le répondeur de Pli indépendamment de la redirection
  Pli répond par la boîte de réception même navigateur fermé. Le réglage, les dates
  et le choix des destinataires restent dans Pli. Seule la redirection est déléguée.

  Scenario Outline: Définir une absence avec sa période et son fuseau
    Given le profil du banc est en service
    When je définis dans Pli une absence du 4 au 8 janvier 2027 à l’heure de New York sans jeton fournisseur
    Then la boîte garde sa réponse dans Pli pour les seuls expéditeurs acceptés <relue> fois
    And la période relue commence et finit aux instants de New York <instants> fois
    And l’écran écrit la période à l’heure de New York <fuseau> fois
    And après l’arrêt, Pli garde le texte mais ne répond plus <arretee> fois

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

  Scenario Outline: Répondre aux nouveaux expéditeurs sans répondeur externe
    Given le profil du banc est en service
    When sans droit sur le répondeur de l’hébergeur, j’active la réponse aux nouveaux expéditeurs dans Pli et règle la redirection
    Then Pli active la réponse pour les nouveaux expéditeurs malgré ce refus <droit> fois
    And la redirection réglée malgré ce refus est relue chez l’hébergeur <redirection> fois
    And l’hébergeur ne garde aucune réponse active <aucune> fois

    Examples:
      | droit | redirection | aucune |
      | 1     | 1           | 1      |
