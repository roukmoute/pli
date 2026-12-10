Feature: Combiner les critères de recherche avancés

  Scenario Outline: Combiner dates, destinataire, pièce jointe et dossier étendu
    Given le profil du banc est en service
    When je combine des critères avancés dans des dossiers rangés en arbre
    Then le dossier étendu compte <rapports> rapports sans critère
    And le dossier seul trouve <dossier> fil avec les critères
    And le dossier avec ses sous-dossiers trouve <arbre> fils avec les critères
    And tous les dossiers trouvent <tout> fils avec les critères
    And les résultats montrent <autres> fil d’un autre compte

    Examples:
      | rapports | dossier | arbre | tout | autres |
      | 5        | 1       | 2     | 4    | 0      |

  Scenario Outline: Compléter en ligne un index qui n’a pas le texte des lettres
    Given le profil du banc est en service
    When je cherche le texte de lettres que je n’ai pas encore lues
    Then l’index seul trouve <index> fil
    And la couverture compte <lettres> lettres connues
    And la couverture compte <textes> textes indexés
    And la recherche en ligne trouve <en_ligne> fils
    And la messagerie complète <complete> recherches
    And les résultats montrent <autres> fil d’un autre compte

    Examples:
      | index | lettres | textes | en_ligne | complete | autres |
      | 0     | 4       | 0      | 2        | 2        | 0      |

  Scenario Outline: Expliquer le périmètre d’une recherche sans résultat
    Given le profil du banc est en service
    When je cherche dans un dossier une lettre rangée dans un autre
    Then la page explique <explique> fois le périmètre et les critères
    And chercher dans tous les dossiers trouve <elargi> fil
    And le panneau avancé montre <criteres> critères retirables
    And la recherche garde <garde> fil avec le critère ajouté

    Examples:
      | explique | elargi | criteres | garde |
      | 1        | 1      | 2        | 1     |
