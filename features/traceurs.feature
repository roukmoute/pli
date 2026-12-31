Feature: Lire son courrier sans signaler son ouverture aux expéditeurs

  Scenario Outline: Afficher le catalogue en laissant les pixels de suivi bloqués
    Given le profil du banc est en service
    When je consulte la protection du fil et autorise les images du catalogue
    Then le fil garde <bandeaux> bandeau de protection
    And je vois <insignes> bouclier sur le message concerné
    And le détail associe <services> service reconnu à l’expéditeur
    And le relais reçoit <avant> demande avant mon accord
    And le relais fournit <illustrations> illustration après mon accord
    And le navigateur fait <fuites> appel direct aux sites de la lettre

    Examples:
      | bandeaux | insignes | services | avant | illustrations | fuites |
      | 1        | 1        | 1        | 0     | 1             | 0      |
