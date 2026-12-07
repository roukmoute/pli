# Installer et développer Pli

## Démarrer Pli

Depuis la racine du dépôt, avec rustup, un compilateur C, GNU Make et Node 24 muni de npm, lancez `make dev`. Si vous utilisez nvm, `nvm install` sélectionne la version du fichier `.nvmrc`. Rustup installe la chaîne du projet au premier appel à Cargo. Le lancement en développement utilise Bash 4.3 ou ultérieur.

Ouvrez <http://127.0.0.1:5173>. L’accueil permet de se connecter à une boîte et restaure la Réception quand la session est encore valide. Vite transmet les requêtes `/api` à Axum. Ctrl+C arrête les deux processus.

| Commande | Résultat |
| --- | --- |
| `make dev` | Lance le serveur Rust et Vite avec rechargement du front. |
| `make lint` | Vérifie le format Rust, lance Clippy sur toutes les cibles avec les avertissements en erreur, puis Biome et TypeScript en mode strict. |
| `make build` | Construit `web/dist/`, puis le binaire `server/target/release/webmail-server`. |
| `make test` | Exécute les tests Rust et les tests du front une fois. |
| `make check` | Lance le lint, compile le projet et exécute les deux suites de tests. |
| `make test-integration` | Peuple un GreenMail temporaire, exécute les tests d’intégration de messagerie puis arrête le banc. |

Les commandes qui utilisent le front installent ses dépendances avec `npm ci` au premier lancement et lorsque le manifeste ou son verrou change. Après `make build`, lancez le binaire depuis la racine. L’API et l’accueil sont alors accessibles sur le même port.

```sh
./server/target/release/webmail-server
```

Dans un second terminal, `curl -s http://127.0.0.1:8080/api/v1/health` renvoie `{"status":"ok"}` si la lecture SQLite réussit.

## Intégration continue

À chaque push et à chaque pull request, le job `check` lance `make lint`, `make build` puis `make test` sur Ubuntu avec les versions de Rust et de Node du dépôt. Il fonctionne sans secret de messagerie.

Le job `integration` du même workflow vérifie le jeu de 20 messages avec Docker. Pour démarrer le banc à la main, choisir un jeu ou consulter les capacités IMAP mesurées, suivez le [guide du banc GreenMail](../bench/README.md).

## Écrire et lancer un test

`scripts/qualite.sh mutation` affiche le tag de départ et rejoue chaque site sélectionné. Les tests d’intégration utilisent un GreenMail jetable. Une équivalence documentée vaut pour une empreinte du fichier, une position et un remplacement précis. Si le fichier change, toute mutation encore survivante demande une nouvelle revue. Le code de sortie 2 signale un témoin en échec et le code 3 un survivant sans justification. [Équivalences examinées](../scripts/mutations-equivalentes.toml)

**Rust.** Ajoutez un `#[test]` au module `tests` du fichier concerné. Pour tester une route, utilisez `#[tokio::test]`. L’instance créée par `let app = crate::test_support::TestApp::new()?;` conserve la base SQLite temporaire migrée, accessible par `app.db`, pendant toute sa portée. Importez `tower::ServiceExt` pour appeler le routeur en mémoire avec `app.router().oneshot(request).await?`. [Exemple de test HTTP](../server/src/http.rs)

**Front.** Placez un fichier `*.test.tsx` à côté du composant ou `*.test.ts` à côté du module. Montez un composant avec `render` et attendez le texte affiché avec `findByText`. Pour le client HTTP, simulez `fetch` avec `vi.stubGlobal`. Vitest utilise jsdom, nettoie les composants montés et restaure les variables globales simulées entre les tests. [Test du composant](../web/src/App.test.tsx) · [Test du client HTTP](../web/src/sync/api.test.ts)

Depuis la racine, `make test` prépare les dépendances et lance les deux suites. Pour cibler une suite ou un fichier, utilisez les commandes suivantes.

| Suite | Toute la suite | Un seul fichier |
| --- | --- | --- |
| Rust | `cargo test --manifest-path server/Cargo.toml --locked` | `cargo test --manifest-path server/Cargo.toml --locked db::tests::` pour `server/src/db.rs` |
| Front | `npm --prefix web test` | `npm --prefix web test -- src/sync/api.test.ts` |

## Configuration

| Variable d’environnement | Défaut | Usage |
| --- | --- | --- |
| `WEBMAIL_LISTEN` | `127.0.0.1:8080` | Adresse d’écoute du serveur et cible du proxy de développement. |
| `WEBMAIL_DATA_DIR` | `./data` | Répertoire local qui accueille `webmail.db`, les fichiers WAL et, dans `files/`, les pièces jointes aux brouillons. Il est créé au démarrage. |
| `WEBMAIL_WEB_DIR` | `web/dist` | Répertoire du front de production servi par Axum, y compris à l’ouverture directe d’une vue. |
| `WEBMAIL_ADMIN_TOKEN` | vide | Jeton à saisir sur `/admin`. L’accès à l’administration exige un jeton configuré côté serveur. |
| `WEBMAIL_ALLOW_TEST_PROFILE` | `0` | La valeur `1` autorise le profil GreenMail local avec certificat de test sur une IP de bouclage. |
| `WEBMAIL_SECRET_KEY` | vide | Clé de 32 octets encodée en 64 chiffres hexadécimaux, requise pour ouvrir une session de courrier. Générez-la une fois avec `openssl rand -hex 32` et conservez-la dans la configuration privée de l’instance. |
| `WEBMAIL_SESSION_TTL_SECONDS` | `28800` | Durée d’une session en secondes à compter de la connexion, soit huit heures par défaut. |
| `WEBMAIL_CHANGE_RETENTION` | `2048` | Nombre de révisions conservées par compte pour le rattrapage, de 1 à 1 000 000. Une baisse du seuil s’applique au démarrage. |
| `WEBMAIL_PAGE_SIZE` | `30` | Nombre de fils d’une page de liste, de 1 à 100, quand la requête ne précise pas `taille`. L’import IMAP garde ses lots de 50 en-têtes. |
| `WEBMAIL_MAX_ATTACHMENT_MB` | `25` | Taille maximale d’une pièce jointe à un brouillon, en mébioctets, de 1 à 1024. |

Sur `/admin`, ouvrez l’administration puis choisissez **Ajouter un serveur**. Renseignez les hôtes IMAP et SMTP, les ports, les modes TLS et les domaines de votre service de messagerie. Le banc local propose IMAPS 3993 et SMTPS 3465. Les ports sont modifiables.

**Tester** affiche la résolution DNS, la connexion TCP, la négociation TLS et l’authentification pour chaque protocole. **Tester et enregistrer** applique le profil après la réussite des deux authentifications. Les identifiants servent uniquement à cette requête. Le diagnostic ne lit ni n’envoie de message.

L’API d’administration utilise l’en-tête `Authorization: Bearer <jeton>`. `GET /api/admin/v1/servers` renvoie les serveurs et les préréglages. `POST /api/admin/v1/servers/test` teste un candidat. `POST /api/admin/v1/servers` le crée et `PUT /api/admin/v1/servers/{id}` le modifie. Ces trois opérations reçoivent un objet JSON contenant `profile` (même structure qu’un préréglage) et `credentials` (champs `username` et `password`). Une sauvegarde refusée renvoie le diagnostic avec le statut HTTP 422 et conserve le profil en service.

Les scénarios de `scripts/acceptation.sh` démarrent un GreenMail Docker temporaire avec le jeu `base`. Pour réutiliser un banc déjà peuplé avec ce jeu, exportez ses deux ports dans `PLI_APS_IMAPS_PORT` et `PLI_APS_SMTPS_PORT`. Les scénarios utilisent les boîtes fictives d’Alice et de Bob du [banc GreenMail](../bench/README.md).

Make génère `.env.example` à partir de `config/example.env`. La commande `make .env.example` permet aussi de le préparer seul. Pour utiliser vos valeurs dans le terminal courant, copiez le modèle dans `.env`, modifiez-le, puis exportez ses variables avant de lancer le service.

```sh
set -a
. ./.env
set +a
```

## Connecter une boîte

Sur `/admin`, associez le domaine des adresses au profil du fournisseur. Pour une connexion, un seul profil actif doit mentionner ce domaine. Pli vérifie ensuite l’adresse complète et le secret auprès de son serveur IMAP, sous TLS. Au premier succès, il crée le profil utilisateur et la boîte rattachée. Les connexions suivantes retrouvent la même boîte. Pour la recette locale, lancez `make bench-up`, activez le profil de test et enregistrez « Banc local » pour `recette.test`.

| Méthode | Opération sur `/api/v1/session` |
| --- | --- |
| `POST` | Reçoit `{"address":"alice@recette.test","password":"alice-test"}` (exemple du banc). Renvoie `account_id`, `address` et `expires_at` (secondes Unix) et pose le cookie de session. Un refus d’identification donne `401 identifiants_invalides`. Une panne IMAP, TLS ou de stockage donne `503 service_indisponible`. |
| `GET` | Renvoie la boîte attachée au cookie. Une session absente, expirée ou fermée donne `401 session_expiree`. |
| `DELETE` | Révoque la session en base, efface le cookie et renvoie `204`. |

### Boîtes rattachées

Depuis l’avatar de la boîte principale, « Ajouter une boîte » vérifie l’adresse et le mot de passe auprès du profil IMAP de son domaine. La boîte principale donne accès à la gestion des rattachements. Une connexion directe avec une adresse secondaire ouvre uniquement son propre courrier. Une boîte déjà utilisée seule peut être rattachée avec ses identifiants et garde alors son index et ses brouillons.

| Requête | Résultat |
| --- | --- |
| `GET /api/v1/accounts` | Liste des boîtes accessibles avec leur identifiant et leur adresse. Le champ `gestion` indique si cette session peut les gérer. |
| `POST /api/v1/accounts` | Vérifie `address` et `password`, démarre la synchronisation et renvoie la session de la nouvelle boîte active. |
| `PUT /api/v1/accounts/{id}/active` | Choisit la boîte par défaut pour la session. Les onglets déjà ouverts continuent à nommer leur propre boîte. |
| `PUT /api/v1/accounts/{id}/etiquette` | Enregistre pour cette boîte un `nom` de 1 à 32 caractères et une `couleur` de 0 à 5. La session principale peut modifier les boîtes qui lui sont rattachées. |
| `DELETE /api/v1/accounts/{id}` | Retire la boîte et ses données locales. Renvoie la session de la boîte restante ou `204` après le retrait de la dernière boîte. |

Les requêtes de courrier indiquent leur boîte dans l’en-tête `X-Pli-Compte`. Les flux d’événements et les liens de téléchargement peuvent fournir `?compte={id}`. Une session qui a accès à plusieurs boîtes reçoit `400 compte_requis` si elle omet la boîte. Une boîte hors de sa portée donne `403 compte_incorrect`. Une lettre absente de la boîte demandée donne `404`.

Avec plusieurs comptes rattachés, la page Réception ouvre `GET /api/v1/views/reception?unifiee=1`. Le serveur détermine les boîtes autorisées par le cookie et lit leurs index dans une seule transaction SQLite. La réponse identifie la boîte de chaque fil avec `compte`. Elle donne dans `boites` l’adresse, l’étiquette (`nom`, `couleur`), le total, les expéditeurs en attente et la révision de chaque compte. Une étiquette personnalisée est conservée en base. Les autres appareils la reçoivent par le flux de révisions existant. Le curseur porte sur la date, le compte et l’identifiant du fil. La limite par défaut est de 30 fils au total. SQLite fusionne les index des comptes dans cet ordre et le serveur lit les résumés des seuls fils retenus.

Dans la Réception unifiée, une annonce SSE déclenche `POST /api/v1/views/reception/changements`. Le navigateur transmet les révisions par compte, la clé du dernier fil visible et le nombre de places ouvertes. Une même lecture SQLite renvoie les résumés modifiés dans cette fenêtre, les identifiants à retirer et les compteurs actuels. En défilant, la même requête ajoute la tranche qui suit la borne. Si un retrait laisse une place libre, le navigateur récupère juste le complément. Après une coupure qui dépasse la rétention du journal, seule la portion affichée des comptes dont la révision a expiré est resynchronisée. Les droits de la session sont vérifiés à chaque requête.


Le navigateur suit les révisions de chaque boîte séparément. Une opération groupée envoie les identifiants de chaque boîte avec son propre en-tête `X-Pli-Compte`. Pour ouvrir une seule Réception, utilisez `/reception/boite?boite={id}`. Un lien existant vers `/reception?boite={id}` ouvre la Réception commune.

Le retrait conserve le courrier chez l’hébergeur. Il supprime de Pli les identifiants enregistrés, l’index, la file d’envoi, les brouillons locaux et les fichiers de cette boîte. Si la boîte principale est retirée, la plus ancienne boîte restante devient principale. Après reconnexion, son adresse permet de gérer les rattachements.

Au premier rattachement, la session s’ouvre une fois les dossiers et le repère INBOX enregistrés ensemble. Le repère contient la génération IMAP et le prochain UID relevés avant l’import. Chaque compte conserve ce repère lors des connexions suivantes et des redémarrages.

Lorsque le serveur annonce `SPECIAL-USE`, ses attributs déterminent les rôles des dossiers. Sinon, le synchroniseur reconnaît les libellés français, allemands et anglais à la racine ou directement sous INBOX. Un sous-dossier personnel tel que `Atelier/Archives` garde son rôle vide.

`GET /api/v1/folders` renvoie les dossiers du compte demandé par la session, dans le tableau `folders`. Chaque entrée contient `id`, `path`, `delimiter`, `hidden` et `role`. Les rôles possibles sont `inbox`, `sent`, `drafts`, `junk`, `trash` et `archive`. Un dossier personnel a le rôle `null`.

Le synchroniseur importe jusqu’à 50 en-têtes par lot, en commençant par les UID les plus récents. Pendant l’import, une seconde connexion vérifie INBOX toutes les cinq secondes. Le serveur conserve un extrait de la partie textuelle et lit les dossiers en lecture seule.

Les listes de fils sont disponibles sur `GET /api/v1/views/reception`, `/api/v1/views/flux`, `/api/v1/views/justificatifs`, `/api/v1/views/favoris` et `GET /api/v1/folders/{id}/messages`. Le paramètre `taille` accepte de 1 à 100 fils. Sans lui, la page suit le réglage `WEBMAIL_PAGE_SIZE`. Pour continuer, transmettez `curseur_suivant` dans le paramètre `curseur` de la même liste. Une fin de liste renvoie `null`. La date de réception et l’identifiant stable du fil déterminent l’ordre entre les pages.

`nouveaux` contient les fils avec au moins une lettre admise non lue. `deja_vus` contient les autres fils. Chaque résumé donne l’expéditeur, l’objet et l’extrait de sa dernière lettre visible, puis les indicateurs et le nombre de lettres du fil. `compteurs` compte les fils de chaque destination. `expediteurs_en_attente` compte les adresses distinctes à trier. La réponse fournit la révision de cette photographie SQLite. Les lectures HTTP utilisent l’index local pendant que le synchroniseur traite les prochains lots IMAP.

`couverture` décrit l’import du dossier consulté, ou d’INBOX pour les trois vues. Avant le décompte IMAP, `attendus` et `proportion_indexee` valent `null`. Après ce décompte, `indexes` et `attendus` comptent des lettres et `proportion_indexee` va de 0 à 1. Un dossier vide déjà vérifié a une couverture de 1.

### Suivre le courrier en direct

`GET /api/v1/events` ouvre un flux SSE pour la session courante. Chaque événement `revision` porte un identifiant numérique et les noms des vues touchées. Un commentaire entretient la connexion toutes les quinze secondes. Les onglets partagent cette connexion avec Web Locks et BroadcastChannel.

`GET /api/v1/changes?depuis=42` rend la nouvelle révision, les résumés modifiés et les identifiants retirés par vue, ainsi que les compteurs absolus. Les deux routes acceptent `compte` pour vérifier que la session appartient encore au compte affiché. L’interface fusionne les résumés par identifiant dans les pages déjà chargées. Les onglets qui prennent le relais relisent la révision courante.

Après une coupure, le navigateur compare sa dernière révision confirmée au journal du compte. Une révision supprimée reçoit HTTP `410` avec le code `revision_expiree`. Pli invalide alors les lectures locales et demande une photographie de la vue affichée. Les opérations d’un appareil de confiance gardent leur identifiant au rejeu. La réponse du serveur détermine si elles sont déjà enregistrées. Le délai de reconnexion commence à 500 ms et monte jusqu’à 30 secondes.

### Parcourir la boîte dans le navigateur

La recette manuelle compare l’import des en-têtes, la lecture des corps et le nombre de non-lus sur une boîte distante et sur le banc local. [Résultats et commande de lecture seule](recette/infomaniak-lecture.md)

La session ouvre Réception. Le menu permet de rejoindre Flux, Justificatifs ou un dossier du compte. La touche H ouvre le menu et Échap rend le focus à son bouton. Le champ de recherche du menu reconnaît les noms accentués. Chaque vue garde ses pages chargées en mémoire pendant la session, avec le fil au focus, la section et l’ancre de défilement. Au retour, SolidJS affiche ces pages pendant qu’une requête actualise leur contenu. Les URL peuvent être rechargées directement, y compris `/dossier/{id}`.

La liste demande la page suivante quand il reste moins de 600 pixels sous la zone visible. « Afficher les fils suivants » fait la même demande au clavier et sert à réessayer après une coupure. Les pages s’ajoutent par identifiant de fil, dans l’ordre du serveur, et chaque vue les garde en mémoire avec sa section, son ancre et sa ligne au focus. Dans une vue de compte, une relecture complète retrouve les pages chargées. La première requête suit la taille réglée et les suivantes demandent les lignes restantes, par tranches de 100 au plus.

Quand la liste change sous un lecteur qui a défilé, la ligne sous le pointeur garde sa place, ou à défaut la première ligne visible. Un fil plus récent que le dernier courrier vu en haut de liste fait apparaître « Nouveautés » avec leur nombre. Cette commande remonte en haut et place le focus sur la première ligne. En haut de liste, le courrier arrivé s’affiche directement.

Dans la liste, un clic sur l’objet ou la touche Entrée ouvre le fil. L’avatar est une case à cocher, utilisable avec Espace. « Sélectionner la page » agit sur les fils affichés dans les deux sections. La coche, le contour et le compteur indiquent la sélection. Chaque vue conserve ses propres choix. « Sélectionner la page » couvre toutes les pages chargées, et le navigateur répartit un lot de plus de 100 fils en plusieurs opérations. L’étoile agit sur sa ligne.

L’étoile, « Marquer comme lu » et « Marquer comme non lu » changent la liste dès le geste. `web/src/sync/operations.ts` garde l’intention dans une file, l’envoie sous un identifiant qu’il choisit, puis interroge le serveur jusqu’à sa conclusion. Une réponse perdue fait repartir la même demande avec le même identifiant, jusqu’à trois envois. Tant que la messagerie n’a pas confirmé, la ligne porte « En attente » et l’étoile un contour pointillé. Ces deux signes n’apparaissent qu’après 0,4 seconde. Un lot marqué quitte la sélection aussitôt. Si la messagerie refuse, les fils concernés retrouvent leur état, reviennent dans la sélection et « Modification non confirmée » donne leur nombre. Une fois l’opération conclue, la vue de l’action et les autres vues chargées qui montrent une cible sont relues.

`POST /api/v1/operations` enregistre une action et répond sans attendre la messagerie. Le corps contient `id`, `type`, `cibles` et, pour désigner des fils, `vue`. `id` est un UUID choisi par le client. `type` vaut `etoile`, `sans_etoile`, `lu`, `non_lu`, `archiver`, `corbeille`, `restaurer`, `supprimer_definitivement`, `vider_dossier`, `deplacer`, `copier`, `vers_indesirables` ou `sortir_des_indesirables`. `cibles` compte de 1 à 100 identifiants. Avec `vue`, ils désignent les fils de cette vue et l’action couvre leurs messages visibles dans cette vue. Sans ce champ, fournissez des identifiants de messages obtenus avec `GET /api/v1/threads/{id}`. Par exemple, `{"id":"0190a1b2-0000-7000-8000-00000000000a","type":"non_lu","cibles":["1-1-3","1-1-4"]}` marque ces deux messages non lus.

La projection SQLite, l’opération et la nouvelle révision du compte sont écrites dans une seule transaction. La réponse donne `id`, `type`, `etat`, `revision` et un couple `id` et `etat` par cible dans `resultats`, dans l’ordre de la demande. L’opération est `en_attente`, puis `confirmee` si au moins un message est confirmé, sinon `refusee`. Une cible est `en_attente`, `confirme`, `partiel`, `refuse` ou `absent`. Une cible inconnue ou d’une autre boîte est `absent`, et une opération sans aucun message à modifier est `refusee` d’emblée. Renvoyer un `id` déjà connu du compte rend son résultat sans rien réappliquer. `GET /api/v1/operations/{id}` rend le même objet à tout moment.

Le synchroniseur applique les opérations d’un compte dans leur ordre d’arrivée, avec une commande `UID STORE` par dossier et par lot de 100 messages. Lu puis non lu aboutit donc à non lu, dans Pli et dans la boîte. Un refus du serveur IMAP, un dossier d’une autre génération ou un message disparu rétablit l’état d’avant pour les seuls messages concernés. Si une action plus récente attend sur le même message et le même indicateur, elle garde la main. Quand la messagerie est injoignable, l’opération reste `en_attente` et repart à la prochaine action, après 10 secondes ou au redémarrage. L’ouverture d’un message applique d’abord les opérations en attente du compte.

« Archiver la sélection » apparaît dans la barre de sélection, « Archiver le fil » ou « Archiver le message » sous le fil ouvert. Le libellé annonce la portée de l’action. Un fil d’un seul message s’archive comme un message. Les fils quittent la liste dès le geste, et le décompte de la page s’ajuste aussitôt. « Archivage en attente pour 2 fils. » reste dans la barre jusqu’à la conclusion, après le même délai de 0,4 seconde que les autres signes d’attente. Un fil refusé revient dans la liste, coché, et « Modification non confirmée » donne le nombre de refus. Le focus rejoint la case « Sélectionner la page », ou le titre de la liste quand elle s’est vidée. Après l’archivage du fil ouvert, la liste reprend sur la ligne voisine. Le dossier qui reçoit les archives ne propose pas la commande.

`Courrier` accepte `lectureEnSerie`. Quand il est vrai, l’archivage du fil ouvert affiche le fil suivant de la liste. Aucun réglage ne l’active encore.

L’opération `archiver` suit les mêmes règles que les autres. Avec `vue`, elle déplace les messages des fils visibles dans cette vue. Sans ce champ, elle déplace les messages désignés. Un message déjà rangé dans le dossier d’archives est `absent`. Sans dossier d’archives, `POST /api/v1/operations` répond 409 avec le code `archives_inconnues` et n’enregistre rien.

`GET /api/v1/folders` donne le rôle `archive` au seul dossier qui reçoit les archives et indique dans `selectable` si un dossier peut contenir du courrier. `PUT /api/v1/folders/archive` avec `{"dossier": 7}` retient pour le compte le dossier personnel qui les recevra, puis rend la liste des dossiers à jour. Ce choix l’emporte sur le rôle annoncé par la messagerie. Un dossier d’un autre compte, non ouvrable ou porteur d’un autre rôle est refusé avec 422 et le code `dossier_invalide`. Le navigateur ouvre cette demande au premier archivage d’un compte sans dossier d’archives, puis lance l’action suspendue.

Le synchroniseur cherche d’abord les messages encore présents avec `UID SEARCH`. Il les déplace avec `UID MOVE`. Sans cette extension, il enchaîne `UID COPY`, `UID STORE +FLAGS.SILENT (\Deleted)` et `UID EXPUNGE` sur ces seuls messages. Sans `MOVE` ni `UIDPLUS`, il refuse l’opération pour ne pas effacer d’autres messages marqués supprimés. Une seconde recherche tranche message par message. Un message parti est confirmé et rattaché à l’UID annoncé par `COPYUID`, un message resté revient dans ses listes. Sans UID annoncé, le message réapparaît à l’import suivant de son dossier d’arrivée. Un message déjà disparu est `absent`. Si la connexion tombe après l’envoi de la commande, le message parti entre-temps compte comme déplacé à la reprise. Un dossier d’arrivée supprimé depuis l’enregistrement refuse l’opération.

« Supprimer la sélection », « Supprimer le fil » et « Supprimer le message » déplacent les fils vers la Corbeille sans confirmation, comme un archivage. Dans la Corbeille, la barre et le fil ouvert proposent à la place « Restaurer » et « Supprimer définitivement ». « Vider le dossier » apparaît dans la Corbeille et les Indésirables tant qu’ils contiennent un fil. Une action définitive ouvre une boîte de dialogue qui cite la portée, par exemple « 2 fils seront supprimés définitivement du dossier Corbeille. ». Le focus s’y ouvre sur « Annuler », Échap renonce et la fermeture rend le focus à la commande. Quand un fil de la Corbeille n’a pas de dossier d’origine connu, « Restaurer » demande d’abord où le remettre.

Dans un fil de plusieurs messages, le menu « Plus » de chaque message propose « Supprimer ce message ». La commande envoie une opération `corbeille` sans `vue`, avec l’identifiant du seul message dans `cibles`. Le navigateur y ajoute `fil`, que le serveur ignore : après la conclusion, il relit ce fil et les listes qui le montrent, sans l’en retirer. Le message quitte le fil dès le geste, le suivant reçoit le focus, ou le précédent au bout du fil, et l’adresse passe à ce voisin si le message jeté y figurait. Un refus le rend au fil avec une alerte. `GET /api/v1/threads/{id}` donne pour chaque message `dossier_corbeille`, l’identifiant de la Corbeille qui le contient, ou `null`. Hors de cette Corbeille, le fil se lit sans ses messages jetés. Ouvert depuis la Corbeille, ou par le lien d’un message jeté, il ne montre qu’eux, avec les commandes de la Corbeille.

L’opération `corbeille` déplace les messages vers le premier dossier de rôle Corbeille et retient leur dossier d’origine. Sans ce dossier, `POST /api/v1/operations` répond 409 avec le code `corbeille_inconnue`. `restaurer` part de la Corbeille ou des Indésirables et ramène chaque message dans son dossier d’origine, tant qu’il existe. Pour les messages sans origine, la demande porte `destination`, l’identifiant d’un dossier ouvrable du compte. Sans lui, le serveur répond 409 avec le code `origine_inconnue` et n’enregistre rien. `supprimer_definitivement` ne vise que des messages de la Corbeille. `vider_dossier` reçoit dans `cibles` la vue d’un dossier de rôle Corbeille ou Indésirables, par exemple `["dossier/5"]`, et vise tous les messages que Pli y connaît à cet instant. Ces deux types effacent avec `UID STORE +FLAGS.SILENT (\Deleted)` puis `UID EXPUNGE` sur les seuls UID visés. Sans `UIDPLUS`, ils sont refusés.

Une page de liste donne dans `total` le nombre de fils de la liste entière. Dans la Corbeille et les Indésirables, un fil porte `sans_origine` quand un de ses messages n’a pas de dossier où revenir. Un message restauré dans la boîte de réception s’y lit de nouveau sans repasser par le tri, sauf si son expéditeur est refusé.

« Plus » se déplie sur « Déplacer » et « Copier » dans la barre de sélection et sous le fil ouvert. Le sélecteur de dossiers qui suit cite le nombre de fils, se filtre au clavier sans tenir compte des accents et ne propose que les dossiers ouvrables du compte, sauf celui de départ. Un fil déplacé quitte sa liste dès le choix. Un fil copié y reste, coché, et la barre annonce la copie en attente. Glisser une ligne affiche le même sélecteur comme zone de dépôt. La ligne saisie emmène la sélection quand elle en fait partie. La zone annonce « Déplacer vers Atelier », ou « Copier vers Atelier » quand Ctrl ou Cmd est enfoncé. Le menu et le glisser appellent la même fonction, `ranger` de `web/src/sync/rangements.ts`. Si la messagerie refuse des fils et que le dossier choisi n’existe plus, le sélecteur se rouvre pour ces seuls fils avec « Ce dossier n’existe plus. Choisissez une autre destination. ».

Les opérations `deplacer` et `copier` portent `destination`, l’identifiant d’un dossier ouvrable du compte. Sans lui, ou s’il a disparu, `POST /api/v1/operations` répond 409 avec le code `destination_inconnue`. `deplacer` suit le chemin de l’archivage. `copier` envoie `UID COPY`, laisse les messages dans leur dossier et ne change aucune liste avant sa confirmation. La copie est rattachée à l’UID annoncé par `COPYUID`. Sans lui, elle apparaît à l’import suivant du dossier d’arrivée. La commande réussit ou échoue pour tous les messages du lot.

« Plus » propose aussi « Déplacer vers Indésirables » quand la messagerie annonce un dossier d’indésirables, sauf depuis ce dossier et depuis la Corbeille. Ce libellé nomme un simple déplacement IMAP. « Signaler à Infomaniak » reste dans la table des libellés pour le parcours qui réalisera ce signalement, et aucun écran ne l’emploie. Dans les Indésirables, « Sortir des Indésirables » remplace « Archiver ».

L’opération `vers_indesirables` déplace les messages vers le premier dossier de rôle Indésirables et retient leur dossier d’origine. Sans ce dossier, `POST /api/v1/operations` répond 409 avec le code `indesirables_inconnus`. `sortir_des_indesirables` ne vise que des messages de ce dossier et ramène chacun dans son dossier d’origine, ou dans la boîte de réception quand l’origine est inconnue. Ces deux opérations suivent le chemin de l’archivage et n’écrivent aucune décision de tri. À l’inverse, refuser un expéditeur ne déplace aucun message : ses lettres restent dans INBOX.

`GET /api/v1/views/favoris` liste les fils dont au moins un message lisible porte `\Flagged`, hors Corbeille et Indésirables. `nombre_messages` y compte les seuls messages étoilés, et une opération lancée avec `"vue": "favoris"` couvre ces mêmes messages. Le menu range « Favoris » après les dossiers à rôle. La page s’ouvre sur `/favoris`. Une décision de tri ne se projette pas sur cette liste : le navigateur la relit après la confirmation.

`POST /api/v1/folders` avec `{"nom": "Devis", "parent": 2}` crée un dossier sous ce parent, ou à la racine de la boîte sans `parent`. `PATCH /api/v1/folders/{id}` reçoit `{"action": "renommer", "nom": "Factures"}`, `{"action": "deplacer", "parent": 5}`, `{"action": "masquer"}` ou `{"action": "afficher"}`. Chaque réponse rend la liste des dossiers à jour. Le nom est transmis en UTF-7 modifié. Il compte au plus 100 caractères et ne contient ni le délimiteur de la messagerie, ni `%`, ni `*`, ni caractère de contrôle. Les refus sont `nom_invalide` et `parent_invalide` (422), `dossier_existant` et `dossier_reserve` (409) et `dossier_introuvable` (404). Un dossier à rôle, y compris celui choisi pour les archives, garde son nom, sa place et son affichage.

Un dossier qui tient un rôle porte partout le nom d’usage du menu : « Réception », « Brouillons », « Envoyés », « Archives », « Indésirables » ou « Corbeille », quel que soit son nom dans la messagerie. Le titre de sa page, le sélecteur de dossiers, la zone de dépôt, les confirmations et la gestion des dossiers le demandent à `nomDossier` de `web/src/courrier/noms.ts`. Quand plusieurs dossiers annoncent le même rôle, seul le premier de la liste prend ce nom : c’est lui que le menu ouvre et que visent `corbeille` et `vers_indesirables`. Les autres gardent le nom de la messagerie, comme les dossiers personnels. Le filtre du sélecteur porte sur le nom affiché.

Le serveur envoie `CREATE` ou `RENAME` sous le verrou d’écriture du compte, puis relit la liste des dossiers par la même connexion. Seule cette liste fait foi. Si la messagerie acquitte un renommage sans l’appliquer, la réponse est 409 avec le code `dossier_refuse`, comme pour un refus. Une panne répond 503 avec `messagerie_indisponible`. Un dossier renommé ou déplacé garde son identifiant, donc ses messages déjà indexés. Ses sous-dossiers le suivent. Masquer est un réglage de Pli, `hidden`, que les découvertes suivantes conservent.

« Gérer les dossiers », en bas du menu, ouvre cette gestion par-dessus le menu. `web/src/sync/arborescence.ts` garde la liste entière, dossiers masqués compris. Chaque changement confirmé met à jour d’un même geste cette liste et le catalogue des dossiers visibles : le menu, le sélecteur de destination et la zone de dépôt suivent sans relecture. Un refus s’affiche dans la boîte de dialogue et laisse le formulaire ouvert. Pendant l’attente de la messagerie, un second changement n’est pas envoyé.

Le scénario de navigation dans `scripts/acceptation.sh` ouvre Chromium avec deux boîtes GreenMail fictives. Le banc utilise le navigateur de Playwright ou un Chromium système et installe celui de Playwright si nécessaire. `PLI_CHROMIUM_BIN` permet de choisir un exécutable. Pour conserver les captures de Réception, du menu et de la boîte vide aux trois formats, définissez `PLI_CAPTURES_NAVIGATION` avec le chemin absolu du dossier souhaité. Ajoutez `PLI_MESURE_RETOUR=1` pour chronométrer 100 retours sur ordinateur après 10 tours d’échauffement. Le fichier `mesure-retour.json` accompagne alors les captures.

Le scénario de pagination reçoit `WEBMAIL_PAGE_SIZE=4` et une boîte de vingt fils, dont dix-neuf à la même date. Il charge les pages au clavier puis par défilement, revient d’un dossier sur une ligne de la troisième page et accepte un expéditeur pendant ce temps. `PLI_CAPTURE_PAGINATION` reçoit le chemin d’une capture prise quand « Nouveautés » apparaît.

Le scénario des actions retient les réponses du serveur pendant qu’il étoile un fil, le marque lu puis non lu. Il vérifie ensuite l’état de la lettre dans la boîte, rejoue une opération, tente d’atteindre la lettre depuis une autre boîte et retire une lettre de la boîte pour provoquer un refus. `PLI_CAPTURE_OPERATIONS` reçoit le chemin d’une capture prise pendant que les réponses sont retenues, avec les signes d’attente.

Le scénario d’archivage passe par un relais IMAP du banc, lancé par `bench/screener.py --archivage`. Ce relais retire la dernière lettre du premier `UID MOVE` de plusieurs lettres : la messagerie confirme alors un fil et laisse l’autre sur place. La sonde consulte un fil, archive les deux autres pendant que la réponse est retenue, vérifie la boîte par IMAP, rejoue l’opération puis reprend le fil refusé. `PLI_CAPTURE_ARCHIVAGE` reçoit le chemin d’une capture prise pendant l’attente. Une seconde capture, suffixée `-avant`, montre la sélection. `PLI_TRACE_ARCHIVAGE` reçoit le chemin d’un fichier `.jsonl` où la sonde ajoute la trace de la reprise au format de `bench/README.md`. Le réseau est alors bridé comme pour la mesure du retour.

Le scénario de la corbeille supprime un fil pendant que la réponse est retenue, le restaure depuis la Corbeille, puis jette deux autres fils. Il annule un vidage, supprime définitivement un seul fil et vide le reste, en lisant la boîte par IMAP à chaque étape. `PLI_CAPTURE_CORBEILLE` reçoit le chemin d’une capture de la demande de confirmation du vidage.

Le scénario de la suppression d’un seul message ouvre une conversation de trois lettres. Un premier essai sur la lettre du milieu reçoit un refus simulé dans le navigateur : la lettre revient dans le fil avec l’alerte. Le second essai est confirmé par la messagerie. Après rechargement, le fil garde les deux autres lettres, et la boîte relue par IMAP place la troisième dans la Corbeille. Ouvert depuis la Corbeille, le fil ne montre que cette lettre, que « Restaurer le message » remet en Réception. `PLI_CAPTURE_SUPPRESSION` reçoit le chemin d’une capture du menu « Plus » de la lettre.

Le scénario du déplacement et de la copie range deux fils par le menu, deux autres par un glisser à la souris, puis copie un fil avec Ctrl. Il compare les deux opérations de déplacement, lit les dossiers par IMAP, vérifie que le sélecteur ignore les dossiers d’un autre compte, puis supprime un dossier pendant que le sélecteur est ouvert. `PLI_CAPTURE_RANGEMENT` reçoit le chemin d’une capture prise pendant un glisser avec Ctrl.

Le scénario des dossiers crée un sous-dossier depuis le menu, lui donne un nom accentué, puis le masque et le réaffiche. Il compte ses entrées dans le menu et dans le sélecteur de destination, lit la liste des dossiers par IMAP et vérifie qu’aucun rechargement de la page n’a eu lieu. `PLI_CAPTURE_DOSSIERS` reçoit le chemin d’une capture de la gestion des dossiers. GreenMail acquitte sans l’appliquer le retour d’un sous-dossier à la racine : les déplacements de dossiers sont vérifiés par les tests du serveur, face à une messagerie simulée.

Le scénario des indésirables y déplace deux fils, en sort un, puis refuse un nouvel expéditeur dont la lettre est arrivée entre-temps. Il compare les totaux des deux listes aux lettres lues par IMAP et compte les décisions de tri. `PLI_CAPTURE_INDESIRABLES` reçoit le chemin d’une capture du dossier avant la sortie.

Le scénario du Flux livre une infolettre et deux reçus après le rattachement, puis accepte leurs expéditeurs par l’API. Il lit l’infolettre dans sa carte, vérifie par IMAP que l’aperçu ne l’a pas marquée comme lue, rejoint la lettre dans son fil et retrouve les reçus aux Justificatifs. `PLI_CAPTURE_FLUX` et `PLI_CAPTURE_JUSTIFICATIFS` reçoivent le chemin d’une capture de chaque liste. Le scénario de la destination ponctuelle classe un seul reçu en Réception pendant que la réponse est retenue, attend le reçu suivant aux Justificatifs, puis étend ce choix à la caisse et relit sa décision. `PLI_CAPTURE_CLASSEMENT` reçoit le chemin d’une capture de l’annonce.

Le scénario du premier brouillon ouvre « Écrire » dans une boîte qui possède un dossier Brouillons. Il colle deux adresses, corrige une adresse incomplète, met en forme une liste, un lien et une citation, puis enregistre trois fois. Il lit ensuite le dossier Brouillons par IMAP, où une seule lettre doit rester, reprend le brouillon par un double-clic depuis la liste et tente un enregistrement à une version périmée. `PLI_CAPTURE_REDACTION` et `PLI_CAPTURE_BROUILLONS` reçoivent le chemin d’une capture de la rédaction enregistrée et de la liste des brouillons.

Le scénario des réponses part d’une lettre reçue avec une adresse de réponse, des copies, une pièce jointe et un contenu piégé. Il y répond sous la lettre, enregistre, puis lit le dossier Brouillons par IMAP pour vérifier le destinataire, `In-Reply-To` et `References`. Il agrandit la réponse, la ferme pour retrouver le fil sur la lettre visée, prépare une réponse à tous sans la garder, puis un transfert avec sa pièce reprise. `PLI_CAPTURE_REPONSE` et `PLI_CAPTURE_TRANSFERT` reçoivent le chemin d’une capture de la réponse rapide et du transfert.

Le scénario de l’agrandissement répond à une lettre hors appareil de confiance : la saisie ne part au serveur que sur demande. Il place le curseur au milieu du texte, agrandit la réponse, compare l’adresse de la page, la signature, les destinataires et le texte, puis tape à la suite pour vérifier l’endroit du curseur. Il réduit la rédaction, la rouvre par la commande du fil, la réduit encore, lit un autre fil puis la reprend par le bandeau. Après l’enregistrement et la fermeture, il vérifie le retour sur la lettre d’origine et compte les brouillons, chez Pli comme dans le dossier Brouillons. `PLI_CAPTURE_AGRANDIR` reçoit le dossier où écrire `reponse-rapide.png` et `redaction-agrandie.png`.

Le scénario des pièces jointes reçoit `WEBMAIL_MAX_ATTACHMENT_MB=1`. Il retient les morceaux d’un fichier pour lire sa progression, annule le transfert, puis le reprend et compare les positions envoyées à ce que le serveur avait reçu. Il coupe ensuite la connexion pendant un autre transfert, vérifie que le texte et la pièce déjà jointe sont intacts, reprend ce fichier et en retire un troisième. Un fichier de 1,5 Mo est refusé avec la taille autorisée. Après un dernier transfert interrompu, il recharge la page et retrouve la pièce « À joindre à nouveau ». `PLI_CAPTURE_PIECES` reçoit le chemin d’une capture de la rédaction et de ses pièces.

### Consulter l’original d’un message

Chaque lettre du fil a un menu **Plus**. Ses en-têtes et son fichier `.eml` proviennent de la boîte du compte actif. `GET /api/v1/messages/{id}/headers` conserve les en-têtes repliés ou répétés. `GET /api/v1/messages/{id}/eml` sert les octets MIME en téléchargement, par tranches IMAP de 64 Kio avec contrôle de la génération du dossier. Ces lectures utilisent `EXAMINE` et `BODY.PEEK`.

Le rendu d’une lettre relève ses pièces jointes : `nom`, `mime`, `taille`, `partie` (le chemin IMAP de la partie, `2` ou `3.2`, celui d’une lettre sans multipart étant `1`), `encodage` (0 sans codage, 1 quoted-printable, 2 base64) et `servi`. `GET /api/v1/messages/{id}/parts/{partie}` ne sert que ces pièces, et seulement à la boîte qui possède la lettre : une autre boîte, une partie inconnue ou un rendu périmé répondent 404. Le serveur lit la partie par `BODY.PEEK[{partie}]<position.65536>`, en tranches de 64 Kio, et la décode au fil de la lecture. Chaque tranche ne livre que des groupes complets de quatre symboles base64, ou des lignes entières en quoted-printable : le reste attend la tranche suivante. La première tranche confirme la pièce avant les en-têtes HTTP, et la suivante n’est demandée qu’une fois la précédente transmise. `servi` garde le type des images PNG, JPEG, GIF et WebP, du PDF et du texte, avec son jeu de caractères s’il est connu. Tout autre format, HTML et SVG compris, part en `application/octet-stream`. La réponse porte toujours `Content-Disposition: attachment` avec le nom encodé selon la RFC 6266, `X-Content-Type-Options: nosniff` et `Content-Security-Policy: default-src 'none'; sandbox`. Le rendu passe à la version 2 : une lettre lue avant cette version est analysée de nouveau à sa prochaine ouverture.

Dans le navigateur, `web/src/courrier/PiecesRecues.tsx` ne lit une pièce qu’à la demande, en flux, avec son avancement et son annulation. « Télécharger » enregistre le fichier sous son nom. « Aperçu » ne s’offre que pour les types conservés par `servi`. Le lecteur, `web/src/courrier/LecteurPiece.tsx`, est un module chargé au premier aperçu. Une image ou un texte s’y montre dans un cadre `sandbox` sans aucun droit. Chromium refuse d’afficher un PDF dans un tel cadre : le PDF garde un cadre ordinaire, où le lecteur du navigateur l’affiche sans jamais l’exécuter comme une page.

Le scénario des pièces reçues ouvre une lettre qui porte le reçu PDF et le timbre du jeu `base`, une page HTML et un dessin SVG qui contiennent un script, et le fichier de mesures de 2 Mio. Il vérifie que l’ouverture ne demande aucune pièce, compare l’empreinte du PDF et du gros fichier téléchargés, et relève les paliers de la barre d’avancement. Il contrôle les en-têtes des pièces HTML et SVG, ouvre l’aperçu du timbre, puis demande le PDF depuis une autre boîte. `PLI_CAPTURE_PIECES_RECUES` reçoit le dossier où écrire `pieces-du-courrier.png` et `apercu-image.png`.

L’impression reprend l’objet, les participants, la date, le corps assaini et les images intégrées. L’ouverture séparée possède son propre lien `/message/{fil}/{id}`. Le transfert par `POST /api/v1/messages/{id}/forward-eml` reçoit l’identifiant du nouveau brouillon, applique la limite des pièces et conserve une copie de la lettre dans la même transaction que le brouillon. La copie déposée dans le dossier Brouillons contient une pièce `message/rfc822` nommée `message.eml`.

### Vérifier le parcours de lecture de bout en bout

```sh
make e2e
```

La commande démarre un banc isolé, un serveur Pli et Chromium sans écran. Le scénario consulte une Réception en cours d’import, vérifie le tri à l’arrivée de deux messages, ouvre un fil et retrouve la décision après redémarrage. Il contrôle aussi le retour à la ligne de lecture à 390 × 844 pixels. Les services de test et la base temporaire sont arrêtés ou supprimés à la sortie.

Sur ordinateur, 10 retours d’échauffement précèdent 100 mesures du clic à la première ligne visible. Chromium simule 10 Mbit/s en réception, 2 Mbit/s en envoi et 80 ms de latence. Le contrôle échoue si le p95 atteint 50 ms ou si une requête précède l’affichage de la liste en cache. Les observations individuelles et la synthèse se trouvent dans `bench/traces/e2e/`. La CI joint ces fichiers à l’exécution du job `e2e`.

### Mesurer une page au milieu de 100 000 messages

```sh
cargo build --manifest-path server/Cargo.toml --locked --release
python3 bench/pages.py server/target/release/webmail-server
```

Le banc requiert Python 3 avec SQLite. Il démarre le serveur sur un port de bouclage et crée 100 000 lettres fictives réparties en 50 000 fils. Il suit les curseurs HTTP jusqu’au milieu de la boîte, chauffe la page de 50 fils puis chronomètre 100 requêtes sur une connexion persistante, jusqu’au décodage du JSON. Il vérifie les identifiants reçus et échoue à partir de 5 ms au p95. Sur le poste de développement le 27 novembre 2026, la médiane était de 0,295 ms et le p95 de 0,584 ms pour 14 207 octets par réponse.

`GET /api/v1/screener` renvoie le tableau `senders` pour la session ouverte. Chaque entrée regroupe les nouvelles lettres d’une adresse en attente et contient `address`, `name`, `last_subject`, `snippet`, `message_count` et `revision`. Les lettres d’INBOX antérieures au repère restent en Réception, même si la même adresse écrit à nouveau et attend une décision.

Depuis « Nouveaux expéditeurs », un choix explicite s’applique aux lettres de cette adresse déjà dans INBOX et à celles qui y arriveront. Accepter admet les fils en Réception, dans Flux ou dans Justificatifs. Refuser les retire des vues de lecture. « Historique du tri » dans le menu de l’avatar permet de consulter les lettres encore présentes et de réviser chaque choix. Le dossier Indésirables et les indicateurs IMAP conservent leur état.

Une lettre de la boîte de réception peut recevoir sa propre destination, qui prime sur celle de son expéditeur. L’opération `changer_destination` de `POST /api/v1/operations` porte `vers` : `reception`, `flux` ou `justificatifs`. Avec `vue`, une cible désigne un fil et couvre ses lettres visibles dans cette vue. Sans elle, une cible désigne une lettre. Pli règle ce changement seul : l’opération est confirmée dès la réponse, sans commande IMAP, et les listes comme les compteurs la suivent dans la même écriture. Sans `vers`, la demande est refusée avec `operation_invalide`. Une lettre hors de la boîte de réception, retenue par le tri ou déjà dans la liste demandée est `absent`. La décision de l’expéditeur ne change pas : ses lettres suivantes, et ses autres lettres sans destination propre, continuent de la suivre. Un expéditeur refusé n’a plus aucune lettre lisible, destination propre ou non. Une lettre déplacée puis revenue dans la boîte de réception sous un UID annoncé par `COPYUID` garde sa destination propre.

Chaque fil d’une page de liste donne dans `message` l’identifiant de sa lettre la plus récente dans cette liste. Le Flux s’en sert pour demander l’aperçu avec `GET /api/v1/messages/{id}`, qui ne marque rien comme lu, et pour ouvrir le fil sur cette lettre. `GET /api/v1/screener/decisions?adresse=…` rend la décision en vigueur pour une adresse, ou 404 avec `expediteur_introuvable`. Le navigateur y lit la révision avant de proposer d’étendre un classement aux prochains messages : ce choix passe par `POST /api/v1/screener/decisions`, avec son contrôle de révision.

Dans le navigateur, `web/src/sync/classement.ts` lance le classement par le chemin des départs : les fils quittent leur liste dès le geste, et la liste d’arrivée est relue à la confirmation. Il ne propose la décision d’un expéditeur que si tous les fils classés viennent de lui, qu’il est accepté et que sa décision envoie ailleurs. `web/src/courrier/Flux.tsx` charge l’aperçu d’une carte quand elle approche de l’écran, dans une zone de hauteur fixe : une image lente ne déplace aucune carte.

`PUT /api/v1/drafts/{id}` enregistre un brouillon sous l’identifiant choisi par le navigateur, un UUID. Le corps porte `version_attendue`, `destinataires` (`to`, `cc` et `bcc`, chacun une liste de `address` et `name`), `objet`, `texte` et `html`. Avec `version_attendue` à 0, le brouillon est créé à la version 1. Sinon la demande remplace la version citée et le brouillon prend la suivante. Si une autre version est en place, la réponse est 409 avec `brouillon_perime` et rien n’est écrasé. Un brouillon inconnu répond 404 avec `brouillon_introuvable`. Renvoyer la même demande après une réponse perdue rend le brouillon déjà enregistré. Le HTML est assaini à l’écriture, avec la politique du lecteur et sans image. L’objet, les adresses et les noms sont bornés et refusent tout caractère de commande, sinon la réponse est 400 avec `brouillon_invalide`. Une adresse incomplète reste dans le brouillon pour être corrigée. `GET /api/v1/drafts/{id}` rend le brouillon, `GET /api/v1/drafts` la liste de ceux du compte avec le début de leur texte, et `DELETE /api/v1/drafts/{id}` l’abandonne.

Chaque brouillon rend `depot` : `en_attente`, puis `depose`, `refuse` ou `sans_dossier`. La réponse à l’enregistrement part sans attendre la messagerie. La file d’écriture du compte dépose ensuite la lettre dans le dossier de rôle `drafts`. Elle cherche les copies du brouillon par l’en-tête `X-Pli-Draft`, ajoute la nouvelle par `APPEND` avec `\Draft` et `\Seen`, puis efface les précédentes par `UID STORE` et `UID EXPUNGE`. Une coupure entre les deux laisse deux copies, que le dépôt suivant retire. Sans effacement ciblé, les anciennes copies restent marquées supprimées. La lettre ne porte que les adresses complètes. Une panne garde le dépôt en attente jusqu’au prochain réveil de la file, et le démarrage reprend les brouillons restés en attente. L’abandon retire la copie de la messagerie, puis le brouillon de la base.

Dans le navigateur, `web/src/sync/redaction.ts` garde une rédaction par brouillon ouvert et une seule pour le nouveau message : un double-clic dans la liste ne lit le brouillon qu’une fois, et une saisie non enregistrée attend le retour sur sa page. L’enregistrement envoie ce qui est à l’écran à partir de la version lue, puis relit le brouillon tant que son dépôt est en attente. `web/src/sync/adresses.ts` lit une saisie ou un collage de destinataires avec la même règle d’adresse que le serveur. L’éditeur, `web/src/courrier/Editeur.tsx`, est un fichier à part que le navigateur charge à la première rédaction. Il met en forme par les commandes d’édition du navigateur, `document.execCommand`.

`POST /api/v1/messages/{id}/reply`, `/reply-all` et `/forward` créent un brouillon prérempli sous l’identifiant `id` donné dans le corps. Le serveur relit la lettre d’origine dans la messagerie, sans la marquer comme lue. Une réponse s’adresse à `Reply-To`, sinon à l’expéditeur. La réponse à tous ajoute les destinataires de À, puis ceux de Cc, sans l’adresse du compte ni doublon. Les Cci ne sont jamais repris. L’objet reçoit `Re:` ou `Fwd:` s’il ne porte pas déjà un préfixe de la même famille. La citation passe par l’assainissement des brouillons : ni script, ni image, ni lien actif. Un transfert reprend le contenu, un rappel des en-têtes et les pièces jointes par référence (`partie`, `nom`, `mime`, `taille`), sans copier leur contenu.

Le brouillon rend alors `en_reponse_a`, `references`, `origine` (la lettre, son fil et le geste : `reply`, `reply-all` ou `forward`) et `pieces_reprises`. Un enregistrement par `PUT` garde ces liens, et la lettre déposée dans Brouillons porte `In-Reply-To` et `References`. Renvoyer la même demande rend le brouillon déjà créé. Le même identifiant pour une autre lettre ou un autre geste répond 409 avec `brouillon_existant`. Une lettre introuvable répond 404 avec `courrier_introuvable`, une messagerie injoignable 503 avec `messagerie_indisponible`. La copie d’un brouillon relue dans le dossier Brouillons ne rejoint aucun fil : la conversation ne montre que les lettres reçues ou envoyées.

Dans le fil, la réponse rapide (`web/src/courrier/Reponse.tsx`) et la page « Écrire » partagent la même rédaction : agrandir la réponse ne relit ni ne recrée rien. Le passage sélectionné suit dans l’état de navigation, sous forme de rangs (`web/src/courrier/curseur.ts`) : chaque élément ouvert avant le point compte pour un et chaque texte pour sa longueur, ce qui distingue une ligne vide de la fin du paragraphe précédent. Avant de quitter le fil, son entrée d’historique prend l’adresse de la lettre visée, où la réduction revient. Tant que la page « Écrire » d’une réponse existe, même réduite, `enGrand()` le signale : la commande du fil la rouvre au lieu d’ouvrir un second éditeur sous la lettre. Les commandes de réponse comptent aussi les rédactions ouvertes dans l’onglet, même jamais enregistrées, que le serveur n’annonce qu’à partir de leur deuxième version. Aucun passage ne prépare donc de second brouillon. Fermée, une réponse rouvre sa lettre d’origine, même reprise depuis un autre fil. Une réponse préparée puis fermée sans avoir été enregistrée est retirée du serveur.

`POST /api/v1/drafts/{id}/attachments` reçoit un morceau de fichier dans le corps de la requête, deux mébioctets au plus. Ses en-têtes le décrivent : `X-Pli-Piece` (l’identifiant de la pièce, un UUID choisi par le navigateur), `X-Pli-Nom` (le nom du fichier, encodé en pourcentage), `Content-Type`, `X-Pli-Taille` (la taille du fichier entier) et `X-Pli-Position` (le rang du premier octet du morceau). Le premier morceau crée la pièce. Le serveur n’écrit qu’un morceau qui suit ce qu’il a déjà reçu, puis rend la pièce avec `recu` et `etat` : `en_cours`, puis `complete`. Sinon la réponse est 409 avec `position_inattendue` et la pièce, pour que le navigateur reprenne à `recu`. À la position 0, une pièce incomplète recommence. Une pièce complète ne se récrit pas. Un fichier déclaré au-delà de `WEBMAIL_MAX_ATTACHMENT_MB` répond 413 avec `piece_trop_grosse` et `taille_max` en octets, sans rien garder. Une déclaration incomplète, ou un morceau qui dépasserait la taille annoncée, répond 400 avec `piece_invalide`. `DELETE /api/v1/drafts/{id}/attachments/{piece}` retire la pièce et son fichier, ou répond 404 avec `piece_introuvable`.

Les fichiers sont écrits dans `WEBMAIL_DATA_DIR/files/<compte>/<pièce>` et décrits par la table `draft_attachments`. Une pièce ne se lit et ne s’écrit qu’avec le compte et le brouillon qui la portent. Le brouillon rend ses pièces dans `pieces`. Elles ne changent pas sa version et ne sont pas copiées dans la lettre déposée dans la messagerie : elles partiront avec l’envoi. Abandonner le brouillon efface ses fichiers. Après un arrêt brutal, le fichier fait foi s’il est plus court que le compte tenu par la base.

Dans le navigateur, `web/src/sync/pieces.ts` envoie chaque fichier par morceaux de 256 Kio, l’un après l’autre : chaque réponse fait avancer la progression, et un transfert qui échoue ne change que l’état de sa pièce. Joindre un fichier à un nouveau message crée d’abord le brouillon tel qu’il est à l’écran. Après un rechargement, une pièce incomplète est « à joindre à nouveau » : le même fichier, reconnu à son nom et à sa taille, la recommence sous le même identifiant.

Le catalogue détaillé est disponible sur `GET /api/v1/screener?details=true` et `GET /api/v1/screener/historique?details=true`. La page suivante utilise `apres` pour les adresses et `GET /api/v1/screener/messages?adresse=…&avant=…&generation=…` pour les lettres. `POST /api/v1/screener/decisions` reçoit `adresse`, `decision`, `destination` et `revision_attendue`. La réponse contient la décision enregistrée, sa révision et celle du compte. Un conflit HTTP 409 fournit ces mêmes champs pour que le second onglet puisse afficher le choix courant et le modifier explicitement.

Le cookie est propre à l’hôte, `Secure`, `HttpOnly` et `SameSite=Strict`. Servez Pli en HTTPS en déploiement et utilisez l’adresse de bouclage en développement. SQLite conserve l’empreinte SHA-256 du jeton et le secret IMAP chiffré en AES-256-GCM. Le chiffrement associe le secret à l’adresse et au profil serveur. Sauvegardez la clé séparément de la base pour pouvoir relire les secrets après restauration.

**Isolation des boîtes.** Chaque route de données de courrier reçoit l’extracteur Axum `CompteAuthentifie`. Ses lectures et écritures filtrent sur `account_id` issu de cette session, y compris lors d’un accès par identifiant de ressource. L’API de santé est publique. L’administration utilise son propre jeton.

## Structure

- `server/` produit le binaire unique `webmail-server`, point d’entrée de l’API et du synchroniseur. SQLite fonctionne en WAL avec une connexion d’écriture et quatre connexions réservées aux lectures. Chaque connexion active les clés étrangères.
- `server/migrations/` contient les migrations SQL numérotées. Ajoutez le prochain dossier, par exemple `002-nom/up.sql`, puis recompilez. Au démarrage, le binaire applique les migrations embarquées dans l’ordre et enregistre la version dans `PRAGMA user_version`. Un schéma plus récent que le binaire interrompt le démarrage.
- `server/src/http.rs` expose l’API sous `/api/v1`. Les erreurs JSON contiennent `code` et `message`. Toutes les réponses d’API portent `Cache-Control: no-store`. Axum sert aussi `web/dist/`. Le navigateur revalide `index.html` à chaque visite et peut conserver un an les fichiers à empreinte de `/assets/`.
- `web/src/` contient l’interface SolidJS et ses CSS Modules. **Aucun composant n’appelle directement `fetch`, IndexedDB ou EventSource.** Les composants passent par les actions métier exportées de `web/src/sync/index.ts`. Le client HTTP typé se trouve dans `web/src/sync/api.ts`.

Les versions exactes des dépendances sont fixées dans les fichiers de verrouillage du projet. [Serveur](../server/Cargo.lock) · [Interface](../web/package-lock.json)
