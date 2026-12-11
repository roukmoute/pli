Feature: Suggérer une adresse déjà utilisée à l’envoi

  Scenario Outline: Retrouver dans À, Cc et Cci les seuls destinataires acceptés de ma boîte
    Given le profil du banc est en service
    When deux boîtes écrivent chacune à une Léa, la mienne aussi à une adresse refusée, puis je commence une lettre
    Then À propose <a> fois la Léa acceptée de ma boîte
    And Cc propose <cc> fois la Léa acceptée de ma boîte
    And Cci propose <cci> fois la Léa acceptée de ma boîte
    And les flèches puis Entrée ajoutent <reprises> destinataire nommé depuis la liste
    And les suggestions montrent <refuses> adresse refusée par le serveur d’envoi
    And les suggestions montrent <expediteurs> correspondant qui m’a écrit sans réponse
    And l’autre boîte voit <autre_boite> destinataire de la mienne
    And Entrée garde <inedits> adresse inédite saisie devant la liste ouverte

    Examples:
      | a | cc | cci | reprises | refuses | expediteurs | autre_boite | inedits |
      | 1 | 1  | 1   | 1       | 0       | 0           | 0           | 1       |
