Feature: Faire remonter un fil sans réponse, comme HEY

  Scenario Outline: Un fil sans réponse remonte à sa date, et une réponse l’annule
    Given le profil du banc est en service
    When j’envoie trois lettres à faire remonter sans réponse
    Then « Va remonter » liste <a_venir> lettre envoyée depuis la flèche d’Envoyer
    And la Réception montre <remontes> fil remonté à sa date
    And le fil remonté s’ouvre <ouvrables> fois depuis la Réception
    And « Retirer » ôte <retraits> fil remonté
    And une réponse annule <annulees> remontée

    Examples:
      | a_venir | remontes | ouvrables | retraits | annulees |
      | 1       | 1        | 1         | 1        | 1        |
