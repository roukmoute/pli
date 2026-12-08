Feature: Prioriser la lecture et le préchargement

  Scenario Outline: Lire pendant l’indexation, précharger au clavier et laisser une lettre lourde attendre
    Given le profil du banc est en service
    When je lis pendant l’indexation de dix mille lettres, précharge et ouvre une lettre lourde
    Then la lecture pendant l’indexation est servie <servies> fois avant le lot suivant
    And deux demandes simultanées du même corps font <recuperations> récupération sur la messagerie
    And le corps préchargé reste non lu <webmail> fois dans le webmail
    And le corps préchargé reste non lu <imap> fois sur la messagerie
    And la lecture au clavier précharge <clavier> corps voisin
    And en économie de données, la lecture au clavier précharge <economie> corps
    And le préchargement de la lettre lourde la récupère <lourdes> fois
    And ouverte par l’utilisateur, la lettre lourde se lit <ouvertes> fois

    Examples:
      | servies | recuperations | webmail | imap | clavier | economie | lourdes | ouvertes |
      | 1       | 1             | 1       | 1    | 1       | 0        | 0       | 1        |
