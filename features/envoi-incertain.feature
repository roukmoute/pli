Feature: Traiter un envoi incertain ou partiellement refusé

  Scenario Outline: Nommer chaque refus, vérifier un envoi coupé et rendre un brouillon refusé
    Given le profil du banc est en service
    When j’envoie trois messages par un serveur d’envoi qui refuse ou coupe selon le destinataire
    Then l’écran nomme <refuses> destinataire refusé parmi les trois
    And l’écran nomme <acceptes> destinataires acceptés parmi les trois
    And la coupure après la lettre laisse <a_verifier> envoi à vérifier
    And le destinataire de la lettre coupée la reçoit <livres> fois sans second envoi
    And la lettre retrouvée dans Envoyés passe <confirmes> fois à acceptée sans action
    And Envoyés garde <copies> exemplaire de la lettre coupée
    And le refus définitif laisse <intacts> brouillon intact
    And la liste des envois compte <envois> envois

    Examples:
      | refuses | acceptes | a_verifier | livres | confirmes | copies | intacts | envois |
      | 1       | 2        | 1          | 1      | 1         | 1      | 1       | 3      |
