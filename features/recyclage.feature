Feature: Recycler le vieux courrier, comme HEY

  Scenario Outline: Les fils dépassés partent à la Corbeille, sauf l’exclu, le contact patient et la réponse récente
    Given le profil du banc est en service
    When je règle le recyclage d’une boîte aux lettres datées et j’exclus un vieux bulletin
    Then la lettre d’accueil du recyclage paraît <accueils> fois dans la Réception
    And le menu du fil exclut <exclusions> fil du recyclage
    And la lettre d’accueil mène <liens> fois au réglage du recyclage
    And une boîte neuve recycle son Flux après <defaut> jours
    And régler le Flux annonce <aussitot> fil recyclé aussitôt
    And la page du recyclage liste <regles> réglages de contacts et de domaines
    And lue, la lettre d’accueil reste <restes> fois dans la Réception
    And le compte mène <comptes> fois à la page du recyclage
    And la Corbeille de la messagerie reçoit <recycles> fils dépassés
    And la Réception de la messagerie garde <gardes> lettres

    Examples:
      | accueils | exclusions | liens | defaut | aussitot | regles | restes | comptes | recycles | gardes |
      | 1        | 1          | 1     | 90     | 1        | 2      | 0      | 1       | 2        | 5      |
