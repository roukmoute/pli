Feature: Joindre, annuler et reprendre un fichier

  Scenario Outline: Joindre des fichiers malgré une annulation, une panne et un rechargement
    Given le profil du banc est en service
    When je joins des fichiers à un brouillon dans le navigateur
    Then le transfert affiche <progression> pour cent après son premier morceau
    And l’annulation arrête <annules> transfert en gardant ce qui est arrivé
    And la reprise repart <reprises> fois de ce que le serveur a reçu
    And la panne d’un transfert laisse <textes> texte intact, objet compris
    And le fichier en panne est repris <repris> fois
    And un autre fichier en panne est retiré <retires> fois
    And le fichier trop gros est refusé <refuses> fois avec la taille autorisée
    And le brouillon garde <gardes> pièces jointes après ce refus
    And le rechargement signale <a_rejoindre> pièce à joindre à nouveau

    Examples:
      | progression | annules | reprises | textes | repris | retires | refuses | gardes | a_rejoindre |
      | 36          | 1       | 1        | 1      | 1      | 1       | 1       | 2      | 1           |
