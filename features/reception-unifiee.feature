Feature: Recevoir les courriers de deux adresses dans une seule boîte

  Scenario Outline: Répondre, archiver et trier depuis la Réception commune
    Given le profil du banc est en service
    When je réponds et archive depuis la réception commune puis accepte un expéditeur sur une seule adresse
    Then la réception commune affiche <reperes> fils avec leur adresse d’origine
    And après reconnexion je retrouve <etiquettes> étiquette personnalisée sur les fils de la boîte choisie
    And le témoin reçoit <signatures> réponse de la boîte qui a reçu le message
    And les serveurs de courrier gardent <archives> originaux chacun dans les archives de sa boîte
    And la sélection commune produit <lots> opérations adressées à leur boîte
    And la seconde boîte garde <attente> expéditeur en attente après la décision de la première

    Examples:
      | reperes | etiquettes | signatures | archives | lots | attente |
      | 2       | 1          | 1          | 2        | 2    | 1       |
