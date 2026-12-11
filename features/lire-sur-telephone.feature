Feature: Lire et répondre sur téléphone

  Scenario Outline: Ouvrir, répondre et revenir au doigt, puis garder chaque écran dans sa largeur
    Given le profil du banc est en service
    When je lis et réponds au doigt sur un téléphone de 390 × 844, puis parcours les écrans aux trois formats et à 200 %
    Then le menu monte du bas de l’écran <menu_bas> fois
    And le menu ouvre la Réception <reception> fois
    And toucher l’objet du troisième fil ouvre ce fil <fil> fois
    And toucher Répondre montre l’éditeur et Envoyer <editeur> fois
    And le clavier ouvert laisse à portée Envoyer et les destinataires <clavier> fois
    And Retour restitue la section, le rang et le défilement <retour> fois
    And le retour du navigateur restitue la section, le rang et le défilement <historique> fois
    And les écrans débordent de côté <debordements> fois aux trois formats et à 200 %
    And <petites> commandes offrent moins de 44 px au doigt

    Examples:
      | menu_bas | reception | fil | editeur | clavier | retour | historique | debordements | petites |
      | 1        | 1         | 1   | 1       | 1       | 1      | 1          | 0            | 0       |

  Scenario Outline: Suivre le lien profond d’une lettre seulement dans une boîte qui la lit
    Given le profil du banc est en service
    When j’ouvre le lien profond d’une lettre sans session, depuis une autre boîte de ma session puis depuis une boîte étrangère
    Then la connexion ramène à la lettre du lien <apres_connexion> fois
    And le lien rétablit la boîte de ma session qui lit la lettre <retablie> fois
    And une boîte étrangère voit <autre_boite> fois la lettre du lien
    And une boîte étrangère est renvoyée à sa Réception <refus> fois

    Examples:
      | apres_connexion | retablie | autre_boite | refus |
      | 1               | 1        | 0           | 1     |
