Feature: Retrouver un correspondant à partir d’un mail

  Scenario Outline: Personnaliser un correspondant et choisir le tri de ses mails
    Given le profil du banc est en service
    When j’ouvre la fiche de l’expéditrice, lui donne un nom et classe ses mails dans le Flux
    Then je retrouve <echanges> fil avec cette personne
    And la fiche rechargée affiche <noms> fois le nom choisi dans le titre
    And le Flux contient <classes> fil de cette expéditrice
    And les autres expéditeurs conservent <intacts> fils en Réception

    Examples:
      | echanges | noms | classes | intacts |
      | 1        | 1    | 1       | 2       |
