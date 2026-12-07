Feature: Passer de la réponse rapide à la rédaction complète

  Scenario Outline: Agrandir une réponse, la réduire, lire un autre fil puis la reprendre
    Given le profil du banc est en service
    When j’agrandis une réponse commencée sous sa lettre, la réduis, lis un autre fil puis la reprends dans le navigateur
    Then l’agrandissement garde <memes> fois le texte, la signature, les destinataires et le brouillon
    And la rédaction complète reprend <curseurs> fois la saisie à l’endroit du curseur
    And la reprise après un autre fil retrouve <reprises> fois le texte complété
    And la messagerie garde <brouillons> brouillon de cette réponse dans Brouillons
    And le webmail connaît <serveur> brouillon après tout le parcours
    And la fermeture rouvre <retours> fois le fil d’origine sur sa lettre

    Examples:
      | memes | curseurs | reprises | brouillons | serveur | retours |
      | 1     | 1        | 1        | 1          | 1       | 1       |
