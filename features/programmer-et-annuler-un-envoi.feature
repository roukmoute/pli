Feature: Programmer et annuler un envoi
  Un envoi programmé attend son échéance, choisie dans un fuseau, et la garde quand le
  webmail redémarre. Tant qu’il n’est pas soumis au serveur d’envoi, un envoi s’annule :
  il ne part pas et son brouillon reste intact. Un délai d’annulation, réglé pour la
  boîte, retient aussi quelques secondes un envoi immédiat.

  Scenario Outline: Un envoi programmé garde son échéance au redémarrage et part à l’heure
    Given le profil du banc est en service
    When je programme un message pour demain à New York puis l’annule, et en programme un second dans quelques secondes
    And le webmail redémarre avant l’échéance
    Then l’échéance s’affiche à l’heure de New York <affichages> fois
    And le message annulé garde son brouillon <brouillons> fois
    And l’échéance du second message survit au redémarrage <gardees> fois
    And le correspondant reçoit <avant> lettre avant l’échéance
    And le correspondant reçoit <recus> lettre en tout

    Examples:
      | affichages | brouillons | gardees | avant | recus |
      | 2          | 1          | 1       | 0     | 1     |

  Scenario Outline: Le délai d’annulation retient un envoi immédiat
    Given le profil du banc est en service
    When je règle un délai d’annulation de cinq secondes, envoie un message puis l’annule, et l’envoie de nouveau
    Then le décompte du délai s’affiche <decomptes> fois
    And l’envoi annulé laisse <annules> lettre au correspondant
    And le nouvel envoi attend la fin du délai <attentes> fois
    And le correspondant reçoit <recus> lettre en tout

    Examples:
      | decomptes | annules | attentes | recus |
      | 2         | 0       | 1        | 1     |

  Scenario Outline: Envoyer rend la Réception, où l’encart retient la lettre dix secondes
    Given le profil du banc est en service
    When j’envoie un message sans régler de délai, l’annule depuis la Réception, puis l’envoie de nouveau
    Then la rédaction rend la Réception <retours> fois
    And le décompte du délai s’affiche <decomptes> fois
    And l’annulation rouvre le brouillon intact <rouvertures> fois
    And l’envoi annulé laisse <annules> lettre au correspondant
    And l’encart annonce puis efface la lettre partie <confirmations> fois
    And le correspondant reçoit <recus> lettre en tout

    Examples:
      | retours | decomptes | rouvertures | annules | confirmations | recus |
      | 2       | 2         | 1           | 0       | 1             | 1     |
