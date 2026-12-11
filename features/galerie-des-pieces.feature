Feature: Afficher la galerie « Pièces du courrier »

  Scenario Outline: Retrouver les pièces par type et par expéditeur, sans celles du tri ni d’une autre boîte
    Given le profil du banc est en service
    When j’ouvre la galerie des pièces depuis le menu, puis une pièce d’un nouvel expéditeur arrive au tri
    Then la galerie montre <pdf> fois le PDF du jeu de base
    And le lien de ce PDF ouvre sa lettre source <source> fois
    And le type PDF et l’expéditeur de la caisse retiennent <combines> pièce
    And le type PDF et une expéditrice d’images retiennent <croises> pièce
    And la galerie montre <tri> pièce de l’expéditeur en attente au tri
    And accepter cet expéditeur fait paraître <acceptee> pièce
    And la galerie montre <autre_boite> pièce d’une autre boîte
    And le chargement initial contient <initial> fois le code de la galerie
    And l’ouverture de la galerie charge son code à part <decoupe> fois

    Examples:
      | pdf | source | combines | croises | tri | acceptee | autre_boite | initial | decoupe |
      | 1   | 1      | 1        | 0       | 0   | 1        | 0           | 0       | 1       |
