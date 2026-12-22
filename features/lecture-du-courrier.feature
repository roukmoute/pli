Feature: Lire une conversation et retrouver sa place

  Scenario Outline: Retrouver en tête des Déjà vus le dernier fil lu ou relu
    Given le profil du banc est en service
    When je précharge puis lis un fil illustré dans le navigateur
    Then le préchargement marque <precharges> messages lus
    And l’ouverture marque <ouverts> messages lus
    And les images distantes contactées avant mon choix sont au nombre de <images>
    And le corps demandé depuis une autre boîte répond avec le code <code>
    And le nombre de requêtes lancées avant de retrouver la liste est <requetes>
    And après rechargement, le reçu plus ancien ouvert en dernier occupe le rang <lu> des Déjà vus
    And après relecture du jardin, son fil occupe le rang <relu> des Déjà vus

    Examples:
      | precharges | ouverts | images | code | requetes | lu | relu |
      | 0          | 1       | 0      | 404  | 0        | 1  | 1    |
