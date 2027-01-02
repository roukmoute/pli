Feature: Suivre les fils de courrier par étapes

  Scenario Outline: Faire avancer un dossier de la demande à la livraison
    Given le profil du banc est en service
    When je crée un workflow, y ajoute un fil, le déplace puis supprime le tableau
    Then je retrouve <etapes> étapes nommées après rechargement
    And je vois <pastilles> pastille de workflow en réception
    And la colonne de départ contient <depart> fiche après le déplacement
    And la colonne d’arrivée contient <arrivee> fiche après rechargement
    And le fil affiche <progression> fois la nouvelle étape
    And il reste <tableaux> workflow après la suppression
    And le fil conserve ses <lettres> lettres

    Examples:
      | etapes | pastilles | depart | arrivee | progression | tableaux | lettres |
      | 2      | 1         | 0      | 1       | 1           | 0        | 3       |
