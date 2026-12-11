Feature: Personnaliser l’identité, la signature et la rédaction
  Chaque boîte signe ses messages d’une identité : un nom affiché et une signature, que
  l’utilisatrice règle depuis le menu de l’avatar. Un nouveau message les prend ; un
  brouillon déjà commencé garde l’expéditeur et le texte qu’il avait. Elle choisit aussi
  d’écrire en HTML ou en texte seul, et si Ctrl ou Cmd + Entrée envoie le message.

  Scenario Outline: Un nouveau message prend le nom affiché et la signature, pas un brouillon commencé
    Given le profil du banc est en service
    When je commence un brouillon, change mon nom affiché et ma signature, puis envoie un nouveau message et ce brouillon
    Then le nouveau message s’ouvre avec le nouveau nom et la nouvelle signature <nouveau> fois
    And le brouillon commencé avant garde son expéditeur et son texte <garde> fois
    And le correspondant reçoit <recus> lettres
    And la nouvelle lettre part sous le nouveau nom affiché <nomme> fois
    And la nouvelle lettre porte la signature en texte et en HTML <signe> fois
    And le brouillon commencé avant part sans nom affiché <anonyme> fois
    And le brouillon commencé avant part sans la signature <sans_signature> fois

    Examples:
      | nouveau | garde | recus | nomme | signe | anonyme | sans_signature |
      | 1       | 1     | 2     | 1     | 1     | 1       | 1              |

  Scenario Outline: Le texte seul et le raccourci d’envoi suivent le réglage
    Given le profil du banc est en service
    When je presse Ctrl + Entrée sans le réglage, puis choisis le texte seul et le raccourci et presse Cmd + Entrée dans un nouveau message
    Then sans le réglage, Ctrl + Entrée laisse le message dans la rédaction <sans> fois
    And en texte seul, la rédaction s’écrit dans une zone de texte <zone> fois
    And avec le réglage, Cmd + Entrée envoie le message <avec> fois
    And le correspondant reçoit <recus> lettre
    And la lettre écrite en texte compte <html> partie HTML
    And la lettre écrite en texte porte le texte saisi <texte> fois

    Examples:
      | sans | zone | avec | recus | html | texte |
      | 1    | 1    | 1    | 1     | 0    | 1     |
