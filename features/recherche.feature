Feature: Chercher dans le dossier actif

  Scenario Outline: Retrouver les fils du bon compte par objet, expéditeur ou texte, page à page
    Given le profil du banc est en service
    When je cherche dans ma boîte des mots qu’une autre boîte emploie aussi
    Then la recherche par objet trouve <objet> fil
    And la recherche par expéditeur trouve <expediteur> fil
    And la recherche dans le texte d’une lettre lue trouve <texte> fil
    And les résultats montrent <autres> fil d’un autre compte
    And la recherche des relevés tient en <pages> pages de deux fils
    And ces pages réunissent <fils> relevés distincts
    And sans le tri, la lettre refusée apparaît <sans_tri> fois
    And avec le tri, la lettre refusée apparaît <avec_tri> fois

    Examples:
      | objet | expediteur | texte | autres | pages | fils | sans_tri | avec_tri |
      | 1     | 1          | 1     | 0      | 3     | 6    | 0        | 1        |

  Scenario Outline: Garder la recherche courante et ouvrir la lettre précise trouvée
    Given le profil du banc est en service
    When je cherche depuis la loupe pendant qu’une réponse traîne
    Then après la réponse tardive, la liste montre <apres_retard> fil
    And la réponse tardive affiche <perdus> relevé de la recherche dépassée
    And la liste courte propose <courte> relevés
    And le résultat ouvre la lettre <rang> de son fil
    And le fil déplie <deplie> fois la lettre trouvée

    Examples:
      | apres_retard | perdus | courte | rang | deplie |
      | 1            | 0      | 5      | 1    | 1      |
