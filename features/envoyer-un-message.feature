Feature: Envoyer un courrier une seule fois

  Scenario Outline: Envoyer une réponse puis reprendre son classement après une coupure
    Given le profil du banc est en service
    And une panne temporaire empêche de confirmer le classement dans Envoyés
    When je réponds avec une pièce jointe et une copie cachée en cliquant deux fois sur Envoyer
    And le webmail redémarre après acceptation SMTP et reprend le classement
    Then le navigateur soumet <clics> demande pour les deux clics
    And le rejeu HTTP retrouve <recus> reçu identique
    And le destinataire reçoit <livres> exemplaire de la réponse
    And la boîte personnelle contient <copies> copie dans Envoyés
    And le message reçu expose <cci> adresse en copie cachée
    And le destinataire retrouve <pieces> pièce jointe complète
    And la conversation contient <reponses> réponse envoyée
    And il reste <brouillons> brouillon témoin dans la messagerie

    Examples:
      | clics | recus | livres | copies | cci | pieces | reponses | brouillons |
      | 1     | 1     | 1      | 1      | 0   | 1      | 1        | 1         |
