Feature: Répondre, répondre à tous et transférer

  Scenario Outline: Répondre à une lettre, à tous ses destinataires, puis la transférer
    Given le profil du banc est en service
    When je réponds à une lettre, à tous, puis je la transfère dans le navigateur
    Then la réponse s’adresse <cibles> fois à la seule adresse de réponse
    And le brouillon déposé porte <liens> fois les liens de la conversation
    And la citation réintroduit <pieges> contenu actif ou image distante
    And fermer la rédaction complète rouvre <retours> fois le fil d’origine
    And la commande de réponse porte <badges> badge de brouillon après rechargement
    And le rechargement de la réponse rapide retrouve <textes> dernière saisie
    And la réponse à tous garde <propres> fois l’adresse du compte
    And la réponse à tous compte <doublons> destinataire en double
    And le transfert reprend <reprises> pièce jointe par référence

    Examples:
      | cibles | liens | pieges | retours | propres | doublons | reprises | badges | textes |
      | 1      | 1     | 0      | 1       | 0       | 0        | 1        | 1      | 1      |
