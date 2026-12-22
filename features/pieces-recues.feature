Feature: Télécharger et prévisualiser une pièce reçue

  Scenario Outline: Télécharger les pièces d’une lettre et fermer leur aperçu par la croix ou par le fond
    Given le profil du banc est en service
    When j’ouvre une lettre puis télécharge et prévisualise ses pièces dans le navigateur
    Then l’ouverture de la lettre lance <requetes> téléchargement de pièce
    And le reçu PDF téléchargé garde <identiques> fois l’empreinte de l’original
    And la grande pièce téléchargée garde <grandes> fois l’empreinte de l’original
    And la grande pièce avance par paliers <flux> fois
    And les pièces HTML et SVG restent <inertes> simples fichiers à télécharger
    And la pièce demandée depuis une autre boîte répond <refus>
    And l’aperçu de l’image s’ouvre <apercus> fois dans un cadre sans droits

    Examples:
      | requetes | identiques | grandes | flux | inertes | refus | apercus |
      | 0        | 1          | 1       | 1    | 2       | 404   | 1       |
