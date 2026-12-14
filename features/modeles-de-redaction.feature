Feature: Rédiger à partir d’un modèle
  Une boîte enregistre des modèles : un nom, un objet et un corps. La rédaction en insère un
  en copiant son contenu dans le brouillon, qui ne garde aucun lien avec lui. Le serveur
  assainit le HTML de chaque modèle, et les modèles d’une boîte restent les siens.

  Scenario Outline: Insérer un modèle dans deux brouillons, puis modifier chacun
    Given le profil du banc est en service
    When j’enregistre un modèle depuis la rédaction, l’insère dans deux brouillons, puis modifie le premier brouillon et le modèle
    Then les deux brouillons reçoivent l’objet et le corps du modèle <inseres> fois
    And après la modification du premier brouillon, le second garde le contenu du modèle <second> fois
    And après la modification du premier brouillon, le modèle garde son contenu <modele> fois
    And après la modification du modèle, les deux brouillons gardent leur contenu <brouillons> fois

    Examples:
      | inseres | second | modele | brouillons |
      | 1       | 1      | 1      | 1          |

  Scenario Outline: Tenir les modèles d’une boîte hors de portée d’une autre et assainir leur HTML
    Given le profil du banc est en service
    When une boîte enregistre un modèle au HTML actif qu’une autre boîte tente de lire, modifier et supprimer
    Then le modèle enregistré ne garde ni script ni gestionnaire d’évènement <assaini> fois
    And l’autre boîte voit <visibles> modèle
    And l’autre boîte essuie <refus> refus sur les modèles

    Examples:
      | assaini | visibles | refus |
      | 1       | 0        | 2     |
