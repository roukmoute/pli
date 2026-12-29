Feature: Lire les listes de fils dans des lignes amples

  Scenario Outline: Chaque ligne est ample et tient dans l’écran
    Given le profil du banc est en service
    When je mesure les lignes de la Réception en bureau et sur téléphone
    Then les lignes sont amples et tiennent dans l’écran <amples> fois
    And le courrier du jour affiche son heure seule <aujourdhui> fois
    And le courrier de la veille affiche Hier à suivi de son heure <hier> fois
    And le courrier plus ancien affiche sa date numérique <anciennes> fois

    Examples:
      | amples | aujourdhui | hier | anciennes |
      | 2      | 2          | 2    | 2         |
