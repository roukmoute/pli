Feature: Garder la même boîte d’une liste à l’autre

  Scenario Outline: La boîte choisie vaut d’une liste à l’autre, jusqu’au retour à toutes
    Given le profil du banc est en service
    When je choisis une boîte de la Réception réunie puis passe d’une liste à l’autre
    Then la Réception du menu garde la boîte choisie <gardees> fois
    And le Flux garde la boîte choisie <flux> fois
    And « Revenir à toutes les boîtes » rend la Réception réunie <toutes> fois
    And le Flux réuni étiquette les lettres de <boites_flux> boîtes
    And les Justificatifs réunis étiquettent les lettres de <boites_justificatifs> boîtes
    And le menu de mon avatar propose <adresses> adresses liées
    And choisir une adresse depuis mon avatar filtre <filtres> fois les Justificatifs
    And choisir Toutes les boîtes depuis mon avatar réunit les Justificatifs de <reunies> boîtes

    Examples:
      | gardees | flux | toutes | boites_flux | boites_justificatifs | adresses | filtres | reunies |
      | 1       | 1    | 1      | 2           | 2                    | 2        | 1       | 2       |
