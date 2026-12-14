Feature: Isoler les comptes l’un de l’autre
  Deux comptes dont les Réceptions portent les mêmes UID se connectent, chacun avec son
  propre cookie. Le second se donne une ressource de chaque sorte : lettres, pièce,
  brouillon, fichier de « Mes fichiers ». Le premier ne doit rien en obtenir, qu’il désigne
  ces ressources par leurs identifiants ou qu’il réclame la boîte du second par l’en-tête de
  compte.

  Scenario Outline: Refuser au premier compte les ressources du second désignées par leurs identifiants
    Given le profil du banc est en service
    When le premier compte demande chaque ressource du second par son identifiant
    Then la liste du second compte répond <liste>
    And la lettre du second compte répond <message>
    And la pièce du second compte répond <piece>
    And l’original EML du second compte répond <eml>
    And la recherche trouve <recherche> lettre du second compte
    And le lien profond vers un fil du second compte répond <lien>
    And le flux d’événements du second compte répond <flux>
    And le brouillon du second compte répond <brouillon>
    And le partage d’un fichier du second compte répond <fichier>
    And les règles de la boîte du second compte répondent <regle>
    And le téléchargement d’un fichier du second compte répond <telechargement>
    And la lettre du premier compte au même UID répond <propre>

    Examples:
      | liste | message | piece | eml | recherche | lien | flux | brouillon | fichier | regle | telechargement | propre |
      | 404   | 404     | 404   | 404 | 0         | 404  | 403  | 404       | 404     | 403   | 404            | 200    |

  Scenario Outline: Refuser au premier compte la boîte du second réclamée par l’en-tête de compte
    Given le profil du banc est en service
    When le premier compte réclame la boîte du second par l’en-tête de compte pour chaque ressource
    Then la liste du second compte répond <liste>
    And la lettre du second compte répond <message>
    And la pièce du second compte répond <piece>
    And l’original EML du second compte répond <eml>
    And la recherche du second compte répond <recherche>
    And le lien profond vers un fil du second compte répond <lien>
    And le flux d’événements du second compte répond <flux>
    And le brouillon du second compte répond <brouillon>
    And le partage d’un fichier du second compte répond <fichier>
    And les règles de la boîte du second compte répondent <regle>
    And le téléchargement d’un fichier du second compte répond <telechargement>

    Examples:
      | liste | message | piece | eml | recherche | lien | flux | brouillon | fichier | regle | telechargement |
      | 403   | 403     | 403   | 403 | 403       | 403  | 403  | 403       | 403     | 403   | 403            |

  Scenario Outline: Garder chaque session à son compte
    Given le profil du banc est en service
    When le second compte reçoit une lettre pendant que le premier écoute son flux, puis se déconnecte
    Then le flux du premier compte reçoit <notifications> événement
    And le flux du second compte annonce sa lettre <annonce> fois
    And la session du premier compte refuse de basculer sur la boîte du second avec le code <bascule>
    And la déconnexion du second compte répond <sortie>
    And l’ancien cookie du second compte répond ensuite <deconnexion>
    And la session du premier compte répond toujours <maintien>

    Examples:
      | notifications | annonce | bascule | sortie | deconnexion | maintien |
      | 0             | 1       | 403     | 204    | 401         | 200      |
