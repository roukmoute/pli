Feature: Ouvrir le webmail par connexion fédérée

  Scenario Outline: Garder la connexion par secret sans fournisseur
    Given le profil du banc est en service
    When je consulte l’annonce de la connexion fédérée
    Then le fournisseur annoncé est <avant>
    When Alice ouvre sa session
    Then le service répond avec le code <http>
    Given le fournisseur fédéré est réglé avec la politique <politique>
    When je consulte l’annonce de la connexion fédérée
    Then le fournisseur annoncé est <apres>

    Examples:
      | avant | http | politique | apres          |
      | aucun | 200  | refus     | Dex de recette |

  Scenario Outline: Retrouver son profil et ses boîtes par une identité liée
    Given le profil du banc est en service
    And le fournisseur fédéré est réglé avec la politique <politique>
    And Alice a lié son identité fédérée à son profil, qui gère aussi la boîte de Bob
    When Alice se connecte par le fournisseur fédéré
    Then la connexion fédérée aboutit sur <issue>
    And la boîte ouverte est <adresse>
    And les boîtes de la session sont <boites>
    And les boîtes à reconnecter sont <reconnecter>

    Examples:
      | politique | issue | adresse            | boites    | reconnecter |
      | refus     | /     | alice@recette.test | alice,bob | aucune      |

  Scenario Outline: Montrer la boîte dont la messagerie refuse le secret
    Given le profil du banc est en service
    And le fournisseur fédéré est réglé avec la politique <politique>
    And Alice a lié son identité fédérée à son profil, qui gère aussi une boîte éphémère
    And la messagerie change le secret de la boîte éphémère
    When Alice se connecte par le fournisseur fédéré
    Then la connexion fédérée aboutit sur <issue>
    And la boîte ouverte est <adresse>
    And les boîtes à reconnecter sont <reconnecter>
    And les boîtes de la session sont <boites>

    Examples:
      | politique | issue | adresse            | reconnecter | boites         |
      | refus     | /     | alice@recette.test | ephemere    | alice,ephemere |

  Scenario Outline: Créer ou refuser une identité inconnue selon la politique
    Given le profil du banc est en service
    And le fournisseur fédéré est réglé avec la politique <politique>
    When Dana se connecte par le fournisseur fédéré
    Then la connexion fédérée aboutit sur <issue>
    When Dana prouve ensuite la boîte de Carol
    Then le service répond avec le code <preuve>
    When Dana se connecte de nouveau par le fournisseur fédéré
    Then la connexion fédérée aboutit sur <retour>

    Examples:
      | politique | issue                    | preuve | retour                |
      | creation  | /?federation=a_rattacher | 200    | /                     |
      | refus     | /?federation=inconnue    | 200    | /?federation=inconnue |

  Scenario Outline: Refuser un retour falsifié
    Given le profil du banc est en service
    And le fournisseur fédéré est réglé avec la politique <politique>
    And Alice a lié son identité fédérée à son profil
    When Alice revient du fournisseur fédéré avec <falsification>
    Then la connexion fédérée aboutit sur <issue>
    And aucune session n’est ouverte par ce retour

    Examples:
      | politique | falsification                    | issue                |
      | creation  | un state étranger                | /?federation=refusee |
      | creation  | le code d’une autre autorisation | /?federation=refusee |
      | creation  | un code déjà échangé             | /?federation=refusee |
      | creation  | aucun cookie de tentative        | /?federation=refusee |
