Feature: Garder des fils pour plus tard

  Scenario Outline: Retrouver ses piles dans deux onglets et après un redémarrage
    Given le profil du banc est en service
    When je range trois fils et en retire un depuis un second onglet
    Then la pile Répondre plus tard affichait <plus_tard> fils avant le retrait
    And la liste de Réception garde <doublons> doublon des fils à traiter
    And la pile De côté affichait <de_cote> fil
    And déplier au clavier ouvre <ouverts> fois le fil choisi
    And le premier onglet garde <restants> fil dans Répondre plus tard après le retrait
    And la liste de Réception retrouve <revenus> fil après le retrait
    And le rangement conserve le dossier et l’étoile de <intacts> lettres
    When je retrouve les piles après le redémarrage du webmail
    Then les deux piles contiennent encore <conserves> fils en tout

    Examples:
      | plus_tard | de_cote | ouverts | restants | intacts | conserves | doublons | revenus |
      | 2         | 1       | 1       | 1        | 3       | 2         | 0        | 1       |
