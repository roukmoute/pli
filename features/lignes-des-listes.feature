Feature: Lire les listes de fils dans des lignes amples

  Scenario Outline: Chaque ligne est ample et tient dans l’écran
    Given le profil du banc est en service
    When je mesure les lignes de la Réception en bureau et sur téléphone
    Then les lignes sont amples et tiennent dans l’écran <amples> fois

    Examples:
      | amples |
      | 2      |
