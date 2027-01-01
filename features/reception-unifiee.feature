Feature: Recevoir les courriers de deux adresses dans une seule boîte

  Scenario Outline: Répondre, marquer comme lu et trier depuis la Réception commune
    Given le profil du banc est en service
    When je réponds et marque comme lu depuis la réception commune puis accepte un expéditeur sur une seule adresse
    Then la réception commune affiche <reperes> fils avec leur adresse d’origine
    And après reconnexion je retrouve <etiquettes> étiquette personnalisée sur les fils de la boîte choisie
    And le témoin reçoit <signatures> réponse de la boîte qui a reçu le message
    And les serveurs de courrier gardent <lus> originaux lus chacun dans la réception de sa boîte
    And la sélection commune produit <lots> opérations adressées à leur boîte
    And la seconde boîte garde <attente> expéditeur en attente après la décision de la première

    Examples:
      | reperes | etiquettes | signatures | lus | lots | attente |
      | 2       | 1          | 1          | 2        | 2    | 1       |

  Scenario Outline: Faire défiler les deux boîtes puis recevoir un changement en direct
    Given le profil du banc est en service
    When je charge trois pages communes puis marque un seul fil comme lu depuis une autre connexion
    Then chaque demande ajoute <tranche> fils toutes boîtes confondues
    And les trois pages contiennent <visibles> fils distincts
    And la mise à jour transmet <resumes> résumé de fil
    And le navigateur relit <pages> pages complètes après la modification

    Examples:
      | tranche | visibles | resumes | pages |
      | 30      | 90       | 1       | 0     |
