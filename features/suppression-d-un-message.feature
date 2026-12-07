Feature: Supprimer un seul message dans un fil

  Scenario Outline: Mettre la réponse du milieu dans la Corbeille malgré un premier refus, puis la restaurer
    Given le profil du banc est en service
    When je mets la réponse du milieu d’un fil dans la Corbeille et la restaure depuis le navigateur
    Then le refus simulé laisse <rendues> lettres dans le fil
    And l’interface annonce <refus> refus de la messagerie
    And le fil garde <gardes> lettres après rechargement
    And la messagerie reçoit <jetes> lettre de ce fil dans la Corbeille
    And la Corbeille montre <en_corbeille> lettre de ce fil
    And la restauration réunit <restaures> lettres en Réception

    Examples:
      | rendues | refus | gardes | jetes | en_corbeille | restaures |
      | 3       | 1     | 2      | 1     | 1            | 3         |
