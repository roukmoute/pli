Feature: Trier les nouveaux expéditeurs en lignes compactes, avec aperçu

  Scenario Outline: Trois nouveaux expéditeurs sur des lignes compactes, une lettre dépliée
    Given le profil du banc est en service
    When je trie trois nouveaux expéditeurs d’une boîte neuve en dépliant une lettre
    Then la page des nouveaux expéditeurs en montre <lignes>
    And en bureau, <compactes> lignes d’expéditeurs tiennent sur 100 pixels de haut
    And en 390 × 844, <mobiles> lignes d’expéditeurs tiennent sur 150 pixels de haut
    And la page des nouveaux expéditeurs déborde <debordements> fois
    And un clic sur la lettre en déplie <apercus> sous sa ligne
    And l’aperçu propose <actions> actions pour accepter puis répondre ou marquer comme lu
    And annuler le vidage laisse <conserves> expéditeurs en attente
    And l’aperçu contacte <distantes> images distantes
    And après l’aperçu, <non_lues> lettre reste non lue
    And un second clic replie <repliees> lettre
    And « Oui » accepte <reception> expéditeur vers la Réception
    And la flèche de « Oui » accepte <flux> expéditeur vers le Flux
    And « Non » refuse <refuses> expéditeur

    Examples:
      | lignes | compactes | mobiles | debordements | apercus | actions | conserves | distantes | non_lues | repliees | reception | flux | refuses |
      | 3      | 3         | 3       | 0            | 1       | 2       | 3         | 0         | 1        | 1        | 1         | 1    | 1       |
