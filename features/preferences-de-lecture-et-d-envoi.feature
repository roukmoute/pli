Feature: Régler les préférences de lecture et d’envoi
  L’administration règle toute l’instance : thème, langue, écriture des heures, largeur de
  lecture, densité et taille des pages, et dit pour chacun si une boîte peut le changer.
  Chaque boîte choisit sa langue, son fuseau, l’écriture des heures, la taille de ses pages,
  le marquage à l’ouverture et la lecture en série. Chaque appareil de confiance garde sa
  largeur de lecture et sa densité ; un appareil partagé les oublie à la déconnexion, avec la
  langue que la boîte lui a donnée. L’écran des préférences dit d’où vient chaque réglage et
  quand il prend effet.

  Scenario Outline: La taille de page choisie fixe la première page, jusqu’à ce que l’administration l’impose
    Given le profil du banc est en service
    When je choisis sept fils par page, puis l’administration impose cinq fils par page à toute l’instance
    Then sans préférence, la première page de Réception compte <defaut> fils
    And avec sept fils par page choisis, la première page en compte <choisis> fils
    And imposée par l’administration, la première page en compte <imposes> fils
    And l’écran des préférences montre la taille héritée et non modifiable <fige> fois
    And le serveur refuse de changer la taille imposée <refuse> fois

    Examples:
      | defaut | choisis | imposes | fige | refuse |
      | 20     | 7       | 5       | 1    | 1      |

  Scenario Outline: L’apparence reste sur l’appareil, la langue et la signature suivent la boîte
    Given le profil du banc est en service
    When je choisis la densité compacte, la lecture large, l’anglais et une signature, puis me reconnecte sur cet appareil et sur un autre
    Then après reconnexion, cet appareil garde sa densité et sa largeur de lecture <garde> fois
    And l’autre appareil s’ouvre en anglais <anglais> fois
    And l’autre appareil reprend la signature <signature> fois
    And l’autre appareil garde sa propre densité et sa largeur <propres> fois

    Examples:
      | garde | anglais | signature | propres |
      | 1     | 1       | 1         | 1       |

  Scenario Outline: En anglais, aucun libellé du dictionnaire ne reste en français
    Given le profil du banc est en service
    When je choisis l’anglais sur la page de connexion, puis dans les préférences de ma boîte
    Then en français, la page de connexion montre ses libellés du dictionnaire <detectes> fois
    And en anglais, la page de connexion garde <connexion> libellé français
    And la page de connexion reste en anglais à la visite suivante <retenue> fois
    And en anglais, le courrier garde <courrier> libellé français

    Examples:
      | detectes | connexion | retenue | courrier |
      | 1        | 0         | 1       | 0        |
