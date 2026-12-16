Feature: Voir son courrier dès l’ouverture de la Réception

  Scenario Outline: L’en-tête laisse paraître le premier fil dans le premier tiers de l’écran
    Given le profil du banc est en service
    When je mesure la place de l’en-tête de la Réception en bureau et sur téléphone
    Then le premier fil paraît dans le premier tiers de l’écran <tailles> fois

    Examples:
      | tailles |
      | 2       |
