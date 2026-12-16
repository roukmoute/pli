Feature: Sélectionner une plage de fils avec Maj et les raccourcis usuels

  Scenario Outline: Maj, Ctrl et Échap règlent la sélection comme dans un explorateur de fichiers
    Given le profil du banc est en service
    When je coche des plages de fils à la souris puis au clavier
    Then Maj+clic coche <plage> fils d’un coup
    And Échap laisse <videes> fil coché
    And Maj+J coche <clavier> fils au clavier
    And Ctrl+A coche les <toutes> fils affichés
    And Ctrl+clic coche <basculees> fil sans l’ouvrir
    And le fil cliqué avec Ctrl s’ouvre <ouvertures> fois
    And marquer la plage non lue en fait passer <nouveaux> dans Nouveaux

    Examples:
      | plage | videes | clavier | toutes | basculees | ouvertures | nouveaux |
      | 4     | 0      | 3       | 5      | 1         | 0          | 2        |
