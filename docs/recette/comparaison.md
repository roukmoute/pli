# Comparer Pli aux références HEY et Infomaniak

Ce dossier prépare la comparaison du produit livré à ses références. Pli n’a pas d’écran pour juger le visuel : les captures, les contrôles automatiques et les tableaux à remplir ci-dessous servent à la personne qui fait la recette.

- Les captures du produit viennent de `make captures`, sur des boîtes fictives du banc, aux trois formats de recette : 390 × 844 (téléphone), 768 × 1024 (tablette) et 1440 × 900 (ordinateur). Elles sont rangées dans [captures/2026-12-15](captures/2026-12-15/).
- Les vues de HEY sont des liens vers ses captures officielles. **Aucune image de HEY n’est copiée dans le dépôt.**
- Chaque écart se rattache à un parcours de la recette, pour qu’une correction ait son scénario.

## Écrans de la recette visuelle

Pour chaque écran, comparer la capture de Pli à la vue officielle, puis remplir la colonne « Écart » : **accepté** (et pourquoi) ou **à corriger** (et le parcours concerné).

| Écran | Pli (390 · 768 · 1440) | Référence officielle | Points à comparer | Parcours | Écart |
| --- | --- | --- | --- | --- | --- |
| Réception vide | [390](captures/2026-12-15/reception-vide-390x844.png) · [768](captures/2026-12-15/reception-vide-768x1024.png) · [1440](captures/2026-12-15/reception-vide-1440x900.png) | [Imbox de bureau](https://www.hey.com/assets/downloads/desktop-imbox.png) · [Imbox mobile](https://www.hey.com/assets/downloads/mobile-imbox.png) | Titre, état vide, compteur de « Nouveaux expéditeurs » conservé quand la liste est vide | Lecture de la Réception | |
| Réception remplie | [390](captures/2026-12-15/reception-remplie-390x844.png) · [768](captures/2026-12-15/reception-remplie-768x1024.png) · [1440](captures/2026-12-15/reception-remplie-1440x900.png) | [Imbox de bureau](https://www.hey.com/assets/downloads/desktop-imbox.png) · [Imbox mobile](https://www.hey.com/assets/downloads/mobile-imbox.png) | « Nouveaux » avant « Déjà vus » ; identité, objet, extrait, date ; objet en gras pour une nouveauté ; pièce, étoile, nombre de messages et réponse distincts | Lecture de la Réception | |
| Menu ouvert | [390](captures/2026-12-15/menu-390x844.png) · [768](captures/2026-12-15/menu-768x1024.png) · [1440](captures/2026-12-15/menu-1440x900.png) | [Menu de bureau](https://www.hey.com/assets/downloads/desktop-hey-menu.png) · [Menu mobile](https://www.hey.com/assets/downloads/mobile-hey-menu.png) | Champ de recherche d’une destination ; six accès fréquents ; dossiers accessibles ; place de la surimpression | Navigation par le menu | |
| Nouveaux expéditeurs | [390](captures/2026-12-15/nouveaux-expediteurs-390x844.png) · [768](captures/2026-12-15/nouveaux-expediteurs-768x1024.png) · [1440](captures/2026-12-15/nouveaux-expediteurs-1440x900.png) | [Screener de bureau](https://www.hey.com/assets/downloads/desktop-the-screener.png) · [Screener mobile](https://www.hey.com/assets/downloads/mobile-the-screener.png) | Nom, adresse complète, objet, extrait ; « Accepter » et ses destinations ; « Refuser » ; une entrée par adresse | Tri des nouveaux expéditeurs | |
| Deux lignes sélectionnées | [390](captures/2026-12-15/deux-lignes-390x844.png) · [768](captures/2026-12-15/deux-lignes-768x1024.png) · [1440](captures/2026-12-15/deux-lignes-1440x900.png) | [Imbox de bureau](https://www.hey.com/assets/downloads/desktop-imbox.png) | Coche et contour de chaque ligne choisie ; barre d’actions de la sélection ; identité de chaque ligne conservée | Sélection et classement | |
| Fil déplié | [390](captures/2026-12-15/fil-deplie-390x844.png) · [768](captures/2026-12-15/fil-deplie-768x1024.png) · [1440](captures/2026-12-15/fil-deplie-1440x900.png) | [Fil de lecture sur ordinateur](https://www.hey.com/assets/downloads/desktop-message-thread.png) | Objet et participants en tête ; pile des messages ; réponse antérieure dépliée ; ordre Répondre, Répondre plus tard, De côté, Plus | Lecture d’un fil | |
| Rédaction avec pièce | [390](captures/2026-12-15/redaction-piece-390x844.png) · [768](captures/2026-12-15/redaction-piece-768x1024.png) · [1440](captures/2026-12-15/redaction-piece-1440x900.png) | [Galerie officielle](https://www.hey.com/press/), vue de rédaction la plus proche | Destinataires, objet, corps ; pièce nommée avec sa taille ; place d’« Envoyer » | Rédaction et envoi | |
| Galerie des fichiers | [390](captures/2026-12-15/fichiers-390x844.png) · [768](captures/2026-12-15/fichiers-768x1024.png) · [1440](captures/2026-12-15/fichiers-1440x900.png) | [Galerie de fichiers sur ordinateur](https://www.hey.com/assets/downloads/desktop-all-files.png) · [Aide de la galerie](https://help.hey.com/article/785-all-files) | Onglets, filtres par type et expéditeur ; nom, taille, date et accès au message source | Fichiers | |
| Après « archiver puis revenir » | [390](captures/2026-12-15/archiver-revenir-390x844.png) · [768](captures/2026-12-15/archiver-revenir-768x1024.png) · [1440](captures/2026-12-15/archiver-revenir-1440x900.png) | [Imbox de bureau](https://www.hey.com/assets/downloads/desktop-imbox.png) | Le fil archivé a quitté la liste ; la ligne qui a pris sa place garde le rang, l’endroit de l’écran et le focus | Archiver et revenir | |

Le jeu de données reprend les lettres de base du banc : un nouvel expéditeur à trier, une réponse dans un fil déjà lu, une lettre d’information, un reçu, un PDF et un relevé joints.

## Contrôles automatiques

`make captures` fait les contrôles suivants sur chaque écran et chaque format, et les écrit à côté des images (`controles-<format>.json`) :

- **titres** : un seul titre de niveau 1, et aucun niveau sauté en descendant ;
- **cibles** : aux formats tactiles, aucune commande visible de moins de 44 × 44 pixels ;
- **débordements** : rien ne déborde de côté ;
- **contrastes** : aucune violation de la règle `color-contrast` d’axe-core (WCAG 2.2 AA) ;
- **focus** : le premier arrêt de tabulation montre un anneau de focus ;
- **actions** (fil) : Répondre, Répondre plus tard, De côté et Plus, dans cet ordre ;
- **ancre** (archiver puis revenir) : la liste revient au rang du fil archivé, au même endroit de l’écran, focus compris.

Bilan du 15 décembre 2026 ([tableau complet](captures/2026-12-15/controles.md)) : tous les contrôles passent, sur les neuf écrans et les trois formats. Les premiers passages avaient relevé deux écarts sur « archiver puis revenir », et la relecture des images deux autres sur la rédaction, tous traités depuis :

- en 390 × 844, l’annonce « Archivage en attente pour 1 fil. » débordait de l’écran jusqu’à 468 pixels : rien ne lui permettait de passer à la ligne après le compte des fils sélectionnés. Elle est désormais un bloc en ligne qui passe à la ligne entier et y replie son texte ;
- en 768 × 1024 et en 1440 × 900, la même annonce paraissait trop peu contrastée : la mesure tombait pendant son apparition en fondu. Les captures attendent désormais la fin des animations ; une fois affichée, l’annonce garde le contraste du texte secondaire, 6,86:1 ;
- sur la rédaction, deux boutons gardaient l’aspect natif du navigateur, ce que les contrôles ne jugent pas. « Programmer… » prend désormais le contour des commandes secondaires de la rédaction, et « Insérer un lien de partage » la forme arrondie des commandes de modèle.

## Latences des parcours comparables

Mesures de Pli reprises du [rapport du 11 décembre 2026](../mesures/rapport-2026-12-11.md) : 100 répétitions après 10 d’échauffement, Chromium de bureau, 10 Mbit/s en réception, 2 Mbit/s en envoi, 80 ms d’aller-retour. La colonne Infomaniak Mail reste à mesurer avec le protocole ci-dessous.

| Parcours | État | Pli, médiane | Pli, p95 | Infomaniak Mail, médiane | Infomaniak Mail, p95 | Date et configuration |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| Retour du fil à la Réception → première liste lisible | chaud | 28,5 ms | 29,6 ms | | | |
| Ouverture d’un fil → texte de la lettre visible | chaud | 41,0 ms | 45,0 ms | | | |
| Archiver → ligne retirée de la liste | chaud | 21,1 ms | 23,9 ms | | | |
| Ouverture → première page lisible, caches vides | froid | 690,8 ms | 706,5 ms | | | |
| Recherche → première page de résultats | chaud | 123,6 ms | 140,3 ms | | | |
| Lettre reçue → objet visible | chaud | 483,2 ms | 530,4 ms | | | |

### Protocole de mesure sur Infomaniak Mail

1. Utiliser la boîte de recette Infomaniak, remplie des mêmes lettres que la boîte de Pli : mêmes expéditeurs, objets, fils, pièces et dates.
2. Mêmes réglages de lecture (densité, largeur, panneau de lecture), même navigateur et même version, même appareil, même taille de fenêtre (1440 × 900), même région.
3. Même profil réseau : 10 Mbit/s en réception, 2 Mbit/s en envoi, 80 ms d’aller-retour, appliqué par les outils du navigateur.
4. Dix répétitions d’échauffement, puis cent répétitions mesurées de chaque parcours, du geste à la première image où le contenu visé est lisible.
5. Noter la médiane et le p95, la date, la version du navigateur, le matériel et le profil réseau dans la dernière colonne.

**Rappel.** Une comparaison « plus rapide » désigne toujours un parcours, un concurrent, une configuration et une date. Hors de ce cadre, elle ne dit rien.
