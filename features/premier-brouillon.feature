Feature: Composer un premier brouillon

  Scenario Outline: Écrire un message, l’enregistrer trois fois puis le reprendre
    Given le profil du banc est en service
    When j’écris un message, l’enregistre trois fois puis le reprends dans le navigateur
    Then le collage de deux adresses crée <colles> destinataires
    And la correction d’une adresse retire <corrigees> signalement
    And la rédaction affiche <annonces> annonce de sauvegarde pendant la saisie et le dépôt
    And la messagerie garde <copies> lettre dans Brouillons après trois enregistrements
    And la reprise retrouve <intacts> fois les destinataires, l’objet et le contenu
    And le double-clic sur le brouillon le lit <sessions> fois
    And la version attendue périmée écrase <ecrasees> brouillon

    Examples:
      | colles | corrigees | annonces | copies | intacts | sessions | ecrasees |
      | 2      | 1         | 0        | 1      | 1       | 1        | 0        |
