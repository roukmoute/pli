Feature: Reconstruire un dossier après changement d’UIDVALIDITY

  Scenario Outline: Resynchroniser la boîte et reconstruire un dossier recréé par la messagerie
    Given le profil du banc est en service
    When une lettre arrive pendant un déplacement puis la messagerie recrée un dossier sous une étoile en attente
    Then la suppression depuis un autre client disparaît <supprimees> fois à la reconnexion
    And l’arrivée pendant le déplacement attend <arrivees> fois dans le tri
    And le déplacement range <archivees> fois sa lettre dans Archives
    And l’étoile en attente sur l’ancien UID passe <a_verifier> fois à vérifier
    And la lettre qui a repris l’UID garde <intactes> fois ses indicateurs
    And le dossier reconstruit montre <lettres> lettres sans doublon
    And la pile Répondre plus tard garde <marques> fil du dossier reconstruit
    And le tri garde <tri> lettre en attente après la reconstruction

    Examples:
      | supprimees | arrivees | archivees | a_verifier | intactes | lettres | marques | tri |
      | 1          | 1        | 1         | 1          | 1        | 2       | 1       | 1   |
