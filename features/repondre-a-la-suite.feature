Feature: Répondre à la suite aux fils mis en attente
  « Répondre plus tard » montre une carte par fil avec sa lettre et sa réponse.
  On peut aussi répondre à plusieurs fils ou les parcourir un par un au clavier. Chaque fil
  garde son propre brouillon et ses destinataires. Un fil ne quitte la pile qu’une fois sa
  réponse acceptée par le serveur d’envoi.

  Scenario Outline: Envoyer une réponse commune aux fils choisis, sans partager les adresses
    Given le profil du banc est en service
    When je consulte trois fils à traiter et en écarte un avant de répondre aux autres avec une pièce jointe
    Then je vois une réponse à côté du message dans <cartes> cartes
    And la consultation de la pile a créé <vides> brouillon
    And les correspondants reçoivent <recus> lettre en tout
    And chaque réponse garde son fil, son destinataire et sa pièce jointe <separes> fois
    And le fil écarté reste seul dans la pile <ecartes> fois

    Examples:
      | cartes | vides | recus | separes | ecartes |
      | 3      | 0     | 2     | 2       | 1       |

  Scenario Outline: Répondre au premier fil, ignorer le deuxième, interrompre le troisième puis reprendre
    Given le profil du banc est en service
    When je réponds au premier fil de la pile à la suite, ignore le deuxième et quitte le troisième en brouillon au clavier, puis reprends la série
    Then la série annonce la position de <annonces> fils
    And la réponse de <focus> fils prend le focus à leur arrivée
    And après l’acceptation de la réponse, la pile compte <restants> fils
    And seul le fil répondu quitte la pile <sortis> fois
    And la reprise retrouve le brouillon du troisième fil et son destinataire <repris> fois
    And il reste <brouillons> brouillon, celui du troisième fil
    And les correspondants reçoivent <recus> lettre en tout
    And une lettre reçue mêle deux fils <melanges> fois

    Examples:
      | annonces | focus | restants | sortis | repris | brouillons | recus | melanges |
      | 3        | 3     | 2        | 1      | 1      | 1          | 1     | 0        |

  Scenario Outline: Un envoi refusé ou incertain laisse son fil dans la pile
    Given le profil du banc est en service
    When je réponds à la suite à trois fils par un serveur d’envoi qui refuse ou coupe selon le destinataire
    Then la série passe au fil suivant après <passages> envois
    And la réponse acceptée sort <sortis> fil de la pile
    And la réponse refusée laisse <refuses> fil dans la pile
    And la réponse coupée, à vérifier, laisse <incertains> fil dans la pile
    And la page de la pile montre encore <retrouves> fils

    Examples:
      | passages | sortis | refuses | incertains | retrouves |
      | 3        | 1      | 1       | 1          | 2         |
