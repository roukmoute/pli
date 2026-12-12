Feature: Signer, vérifier et chiffrer avec OpenPGP
  La boîte garde dans le navigateur la clé privée de chaque identité, chiffrée par sa
  phrase secrète, et les clés publiques de ses correspondants. Une lettre se signe ou se
  chiffre dans le navigateur, pièces comprises, et le serveur la transmet telle quelle.
  Le lecteur vérifie une lettre signée, déchiffre une lettre chiffrée, et dit l’état de
  la signature en toutes lettres. OpenPGP.js ne se charge qu’à la demande.

  Scenario Outline: Le correspondant déchiffre la lettre et sa pièce, puis vérifie la signature
    Given le profil du banc est en service
    When je garde ma clé et celle du correspondant, puis lui envoie une lettre signée et chiffrée avec une pièce
    Then le chargement initial contient <initial> fichier OpenPGP
    And OpenPGP se charge dans <separes> fichier à part
    And la clé privée ou sa phrase figure dans <fuites> requête
    And la lettre reçue montre <clairs> fois son texte ou sa pièce en clair
    And le correspondant déchiffre <textes> fois le texte
    And le correspondant déchiffre <pieces> fois la pièce
    And le correspondant vérifie <valides> fois la signature

    Examples:
      | initial | separes | fuites | clairs | textes | pieces | valides |
      | 0       | 1       | 0      | 0      | 1      | 1      | 1       |

  Scenario Outline: Le lecteur dit l’état de chaque signature et déchiffre une lettre chiffrée
    Given le profil du banc est en service
    When je reçois une lettre signée, la même altérée, une lettre signée par une clé inconnue et une lettre chiffrée, puis les ouvre
    Then le lecteur annonce <valides> signatures valides
    And le lecteur annonce <invalides> signature invalide
    And le lecteur annonce <absentes> clé de vérification absente
    And le lecteur déchiffre <dechiffrees> lettre dans son cadre isolé

    Examples:
      | valides | invalides | absentes | dechiffrees |
      | 2       | 1         | 1        | 1           |

  Scenario Outline: Sans clé d’un destinataire, rien ne part sans décision explicite
    Given le profil du banc est en service
    When je chiffre une lettre pour un correspondant sans clé, continue à écrire, puis décide de l’envoyer sans chiffrer
    Then la boîte de dialogue nomme <nommees> adresse sans clé
    And <avant> demande d’envoi part avant la décision
    And le correspondant reçoit <recus> lettre
    And la lettre reçue est en clair <claires> fois

    Examples:
      | nommees | avant | recus | claires |
      | 1       | 0     | 1     | 1       |
