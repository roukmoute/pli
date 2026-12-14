Feature: Partager un fichier par lien révocable
  Un fichier de « Mes fichiers » se partage par un lien que la rédaction insère dans le
  message, en disant son échéance et sa portée : toute personne qui a le lien télécharge le
  fichier sans session. Un lien révoqué, expiré ou dont le fichier est supprimé ne s’ouvre
  plus, et sa réponse ne dit rien du fichier. Le jeton n’est gardé que haché.

  Scenario Outline: Insérer un lien de partage dans un message, puis télécharger le fichier sans session
    Given le profil du banc est en service
    When j’importe un fichier, insère son lien de partage dans un nouveau message et l’envoie, puis ouvre le lien sans session
    Then la rédaction annonce l’échéance et la portée du lien <annonce> fois
    And le correspondant reçoit le lien dans <recues> lettre
    And le lien ouvert sans session télécharge le fichier à l’identique <identique> fois
    And la base ne garde le jeton que haché <hache> fois

    Examples:
      | annonce | recues | identique | hache |
      | 1       | 1      | 1         | 1     |

  Scenario Outline: Un lien révoqué, expiré ou dont le fichier est supprimé ne s’ouvre plus
    Given le profil du banc est en service
    When je révoque un lien dans Mes fichiers, laisse expirer un autre, supprime le fichier d’un troisième et invente un jeton
    Then le lien révoqué répond <revoque>
    And le lien expiré répond <expire>
    And le lien du fichier supprimé répond <supprime>
    And le jeton inventé répond <invente>
    And ces réponses ne disent rien du fichier <muettes> fois

    Examples:
      | revoque | expire | supprime | invente | muettes |
      | 410     | 410    | 410      | 410     | 1       |
