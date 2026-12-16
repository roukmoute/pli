# Banc de courrier GreenMail

Depuis la racine du dépôt, avec Docker Compose, Python 3.11 ou ultérieur et GNU Make, lancez le banc puis peuplez-le.

```sh
make bench-up
make bench-seed DATASET=base
# Utiliser la boîte, puis arrêter le banc
make bench-down
```

`bench-up` attend la bannière IMAP. `bench-seed` recrée le conteneur du projet Compose avant chaque import. Cette commande remplace tous les messages et dossiers des trois comptes, y compris ceux ajoutés à la main. `bench-down` supprime les conteneurs de tous les profils, leurs volumes et leur réseau. GreenMail conserve les boîtes en mémoire.

## Changements en direct

GreenMail annonce `IDLE` dans sa réponse IMAP à `CAPABILITY`. Pli surveille ainsi INBOX sur une connexion par compte. Un dossier ouvert réveille ce synchroniseur. Le même synchroniseur vérifie les autres dossiers toutes les trois minutes. Sur un serveur qui propose uniquement IMAP de base, le sondage de réception a lieu toutes les cinq secondes. Le flux HTTP transmet la révision et le nom des vues touchées. Les résumés sont lus via l’API privée des changements.

## Reprise sur un appareil de confiance

Le scénario `features/cache-prive.feature` ouvre deux sessions Chromium sur une boîte fictive. Il intercepte les requêtes de l’API pour vérifier que la liste, la position de lecture et le corps assaini reviennent depuis IndexedDB. Une décision de tri prise dans la seconde session invalide la copie du premier appareil dès l’ouverture du document. La session qui a laissé la case « Appareil de confiance » désactivée garde son stockage de courrier vide.

## Se connecter

Les ports sont publiés sur `127.0.0.1`. Les deux ports TLS utilisent le certificat de test de GreenMail.

| Protocole | Port local | Variable pour changer le port |
| --- | ---: | --- |
| IMAP | 3143 | `PLI_BENCH_IMAP_PORT` |
| IMAPS | 3993 | `PLI_BENCH_IMAPS_PORT` |
| SMTP | 3025 | `PLI_BENCH_SMTP_PORT` |
| SMTPS | 3465 | `PLI_BENCH_SMTPS_PORT` |

| Identifiant de connexion | Mot de passe fictif |
| --- | --- |
| `alice@recette.test` | `alice-test` |
| `bob@recette.test` | `bob-test` |
| `carol@recette.test` | `carol-test` |

L’API de GreenMail écoute sur le port 3880 (`PLI_BENCH_API_PORT`) : la recette y crée une boîte éphémère, puis change son secret.

## Connexion fédérée

Le profil Compose `federation` ajoute Dex, fournisseur OpenID Connect fictif, sur le port 5556 (`PLI_BENCH_DEX_PORT`) :

```sh
COMPOSE_PROFILES=federation make bench-up
```

Son émetteur est `http://127.0.0.1:5556/dex` et son client `pli`, de secret fictif `pli-dex-secret-fictif`. Il accepte les adresses de retour de la recette et de `make dev`, sur les ports 8080 et 5173. Ses identités `alice`, `bob` et `dana@recette.test` ont pour mot de passe leur nom suivi de `-dex`. `scripts/acceptation.sh` démarre Dex à côté de GreenMail, sur un port libre qu’il choisit avant le démarrage : l’émetteur l’écrit dans chaque jeton.

## Lire les grands jeux avec Dovecot

Sur le jeu `100k`, GreenMail 2.1.15 met près de douze minutes à servir l’en-tête du dernier message. Pendant ce temps, sa pile Java passe par `ImapSessionFolder.getMsn` et `ListBasedStoredMessageCollection.getMessageUids`. Le profil Compose `dovecot` ajoute Dovecot 2.4.5, avec les mêmes comptes et les mêmes secrets fictifs, sur le port 3144 (`PLI_BENCH_DOVECOT_PORT`) :

```sh
make bench-seed DATASET=100k SERVEUR=dovecot
```

Comme GreenMail, Dovecot accepte ici les secrets en clair : il n’écoute que sur la boucle locale. Il n’indexe pas le texte des messages, puisque Pli tient son propre index, et ne force pas chaque message sur le disque, puisque le banc se recrée à chaque peuplement. Il range les messages au format sdbox, où l’index retrouve chaque message, plutôt qu’au format maildir de l’image, où chaque dépôt relit tout le dossier. Ses messages vivent dans un volume anonyme, que `bench-seed` renouvelle et que `bench-down` supprime.

`bench/jeux_imap.py` mesure à part le peuplement, le comptage et la lecture de l’en-tête du dernier message. La lecture se fait d’abord dans le délai normal du client de recette, 30 secondes, puis, s’il ne suffit pas, jusqu’à la réponse du serveur :

```sh
python3 bench/jeux_imap.py 100k --serveur dovecot
```

Chaque mesure démarre sa messagerie dans son propre projet Compose, sur des ports libres, puis l’arrête. Le détail va dans `target/jeux-imap/<serveur>-<jeu>.json` : image et empreinte, accueil et capacités IMAP, machine et charge.

Mesures du 16 décembre 2026, avec la graine 42, sur une seule machine pour le client et la messagerie : AMD Ryzen 9 8945HS, 16 cœurs, 61 Gio de mémoire, Linux 6.12, charge moyenne sur une minute entre 3,6 et 5,1. Le peuplement dépose les messages un à un par `APPEND`. Le comptage ouvre INBOX en lecture seule, par `EXAMINE`. La lecture ouvre INBOX à son tour, puis demande l’en-tête Message-ID du dernier message.

| Messagerie | Jeu | Peuplement | Comptage | Lecture | Lecture dans les 30 s |
| --- | --- | ---: | ---: | ---: | --- |
| GreenMail 2.1.15 | `10k` | 11,5 s | 0,043 s | 1,196 s | Oui |
| GreenMail 2.1.15 | `100k` | 103,8 s | 0,048 s | 699,827 s | Non |
| Dovecot 2.4.5 | `10k` | 16,9 s | 0,003 s | 0,003 s | Oui |
| Dovecot 2.4.5 | `100k` | 444,7 s | 0,009 s | 0,010 s | Oui |

Les images sont `greenmail/standalone:2.1.15`, d’empreinte `sha256:309ba544ea482e5d4265d09921cdab07c8dad2cc4481d715c9b8ff5d3f0a149f`, et `dovecot/dovecot:2.4.5`, d’empreinte `sha256:2564985c2ab4ed7e6390256ce6ecbe771c9a346241bc9e56f7d10585c7b51aa4`. Au format maildir de l’image, Dovecot peuplait le jeu `10k` en 52,0 s et le jeu `100k` en 4 390,7 s, soit 73 minutes, puis lisait le dernier en-tête en 0,018 s et 0,217 s.

Au format sdbox, Dovecot dépose encore chaque message un peu plus lentement à mesure que la boîte grandit : 1,7 ms en moyenne sur le jeu `10k`, 4,4 ms sur le jeu `100k`. Comptez sept à huit minutes pour peupler ce dernier.

## Choisir les messages

| `DATASET` | Messages dans INBOX d’Alice | Usage |
| --- | ---: | --- |
| `vide` | 0 | Premier rattachement à une boîte vide |
| `base` | 20 | Lecture, tri, pièces jointes et intégration continue |
| `10k` | 10 000 | Import et pagination en local |
| `100k` | 100 000 | Indexation et recherche en local |

Bob et Carol commencent avec une boîte vide pour chaque jeu. Chez Alice, `Atelier` est un dossier personnel. `Gesendet`, `Papierkorb` et `Archives` permettent de vérifier les rôles des Envoyés, de la Corbeille et des Archives.

La graine par défaut est `42`. Par exemple, `make bench-seed DATASET=10k SEED=7` reproduit le même ordre, les mêmes octets MIME, dates, liens de fil et indicateurs de lecture à chaque exécution. Les UID des messages repartent de 1. GreenMail et Dovecot attribuent tous deux une nouvelle génération IMAP (`UIDVALIDITY`) à la boîte recréée.

Les jeux de 10 000 et 100 000 messages prolongent le jeu de base avec des conversations de 25 messages. Pour les lire par IMAP dans des délais normaux, voyez [Lire les grands jeux avec Dovecot](#lire-les-grands-jeux-avec-dovecot).

| Position dans INBOX | Cas de recette |
| --- | --- |
| 1 | Premier message d’un nouvel expéditeur, à trier |
| 2 et 3 | Message déjà lu, puis réponse non lue liée par `In-Reply-To` et `References` |
| 4 | Lettre d’information avec `List-ID` et lien de désinscription |
| 5 | Reçu avec le PDF de référence [recu.pdf](fixtures/recu.pdf) |
| 6 | Versions texte et HTML, timbre PNG joint par `cid:` et image distante sur `images.recette.test` |
| 7 | Objet et texte avec accents, caractères japonais, grecs et cyrilliques |
| 8 et 9 | Même en-tête `Date` et même `INTERNALDATE` IMAP |
| 10 et 11 | Même objet, identifiants distincts et aucune référence de fil |
| 12 | Pièce jointe de 2 Mio pour les essais de téléchargement |
| 13 et suivants | Conversations de l’atelier pour la lecture et la recherche |

## Capacités après authentification

Échange relevé sur le port IMAP de `greenmail/standalone:2.1.15` le 27 novembre 2026.

```text
a1 LOGIN alice@recette.test alice-test
a1 OK LOGIN completed.
a2 CAPABILITY
* CAPABILITY IMAP4rev1 LITERAL+ UIDPLUS SORT IDLE MOVE SASL-IR AUTH=XOAUTH2 QUOTA
a2 OK CAPABILITY completed.
```

Échange relevé sur le port IMAP de `dovecot/dovecot:2.4.5`, avec la configuration du banc, le 16 décembre 2026.

```text
a1 LOGIN alice@recette.test alice-test
a1 OK [CAPABILITY IMAP4rev1 IMAP4rev2 SASL-IR LOGIN-REFERRALS ID ENABLE IDLE SORT SORT=DISPLAY THREAD=REFERENCES THREAD=REFS THREAD=ORDEREDSUBJECT MULTIAPPEND URL-PARTIAL CATENATE UNSELECT CHILDREN NAMESPACE UIDPLUS LIST-EXTENDED I18NLEVEL=1 CONDSTORE QRESYNC ESEARCH ESORT SEARCHRES WITHIN CONTEXT=SEARCH LIST-STATUS BINARY MOVE REPLACE SNIPPET=FUZZY PREVIEW=FUZZY PREVIEW SPECIAL-USE STATUS=SIZE SAVEDATE COMPRESS=DEFLATE INPROGRESS NOTIFY LITERAL+ UTF8=ACCEPT FILTER=SIEVE] Logged in
a2 CAPABILITY
* CAPABILITY IMAP4rev1 IMAP4rev2 SASL-IR LOGIN-REFERRALS ID ENABLE IDLE SORT SORT=DISPLAY THREAD=REFERENCES THREAD=REFS THREAD=ORDEREDSUBJECT MULTIAPPEND URL-PARTIAL CATENATE UNSELECT CHILDREN NAMESPACE UIDPLUS LIST-EXTENDED I18NLEVEL=1 CONDSTORE QRESYNC ESEARCH ESORT SEARCHRES WITHIN CONTEXT=SEARCH LIST-STATUS BINARY MOVE REPLACE SNIPPET=FUZZY PREVIEW=FUZZY PREVIEW SPECIAL-USE STATUS=SIZE SAVEDATE COMPRESS=DEFLATE INPROGRESS NOTIFY LITERAL+ UTF8=ACCEPT FILTER=SIEVE
a2 OK Capability completed (0.001 + 0.000 secs).
```

| Extension | GreenMail 2.1.15 | Dovecot 2.4.5 |
| --- | --- | --- |
| IDLE | Oui | Oui |
| MOVE | Oui | Oui |
| UIDPLUS | Oui | Oui |
| CONDSTORE | Non | Oui |
| QRESYNC | Non | Oui |
| SPECIAL-USE | Non | Oui |

Les tests d’intégration et la recette restent sur GreenMail. Avec Dovecot, Pli emprunte les chemins de `CONDSTORE` et de `SPECIAL-USE`, que GreenMail n’annonce pas : un écart de comportement entre les deux serveurs relève d’abord de ces extensions.

## Tester l’intégration

`make test-integration` vérifie les fixtures, peuple le jeu de base, lance les tests Rust marqués puis supprime son projet Compose, y compris si un test échoue. Docker attribue ses quatre ports pour permettre l’exécution pendant une recette manuelle. Pour ajouter un test, préfixez son nom avec `greenmail_`, marquez-le `#[ignore = "requiert le banc GreenMail"]` et lisez le port IMAP dans `PLI_BENCH_IMAP_PORT`. Le job CI `integration` exécute cette cible.

## Écrire une trace de mesure

Dans `bench/traces/`, un fichier `.jsonl` contient un objet JSON UTF-8 par ligne, pour une répétition d’un parcours. Le fichier [exemple.jsonl](traces/exemple.jsonl) illustre une ouverture en cache et un archivage avec des valeurs fictives.

| Champ | Valeur attendue |
| --- | --- |
| `version`, `parcours` | Entier `1` et nom stable du parcours, par exemple `ouvrir_fil` ou `archiver`. |
| `origine_utc` | Instant UTC au format RFC 3339 correspondant au zéro de l’horloge monotone du client. |
| `clic` | Horodatage de l’action, en millisecondes depuis cette origine. |
| `rendu_contenu` | Horodatage où le contenu visé devient lisible ou la modification visible. Un squelette de chargement garde la mesure ouverte. |
| `confirmation_distante` | Horodatage où le client reçoit la confirmation durable de l’action. Une lecture en cache utilise `null`. |
| `conditions` | Jeu et graine, état du cache (`chaud`, `froid_serveur_pret` ou `premier_rattachement`), fournisseur et version, navigateur et version, appareil, fenêtre en pixels, débits et aller-retour réseau. |
| `phase`, `resultat` | `echauffement` ou `mesure`, puis `ok` ou `erreur`. Pour un échec, ajouter un `code_erreur` stable et mettre à `null` chaque étape non observée. |

Les trois horodatages partagent la même horloge et acceptent les fractions de milliseconde. Calculez la latence visible par `rendu_contenu - clic` et la latence confirmée par `confirmation_distante - clic`. Si le parcours les mesure, ajoutez dans `mesures` les durées `cpu_navigateur_ms`, `serveur_ms`, `fournisseur_ms` et `attente_reseau_ms`. Conservez uniquement des conditions anonymisées et des codes techniques dans les traces.

## Mesurer les budgets de latence

`make perf` mesure, hors CI, les parcours du tableau des performances du cahier. Il construit le front et le serveur release, lance GreenMail et Chromium sans écran, impose 10 Mbit/s en réception, 2 Mbit/s en envoi et 80 ms d’aller-retour, puis répète chaque parcours dix fois pour l’échauffement et cent fois pour la mesure. Comptez une demi-heure environ.

Les traces de chaque parcours vont dans `target/perf/traces/`, au format ci-dessus. Elles ajoutent `requetes_avant_rendu` (requêtes parties entre le geste et le rendu), `octets` (volume transféré), et dans `mesures` l’attente de la notification (`attente_notification_ms`) pour une lettre arrivée. L’acceptation d’un expéditeur ajoute `autres_onglets`, l’instant où le second onglet voit la même entrée disparaître. Le premier rattachement ajoute `progression.import_en_cours`.

`e2e/perf/rapport.mjs` en tire `docs/mesures/rapport-AAAA-MM-JJ.md`. Le rapport donne pour chaque parcours la médiane, le p95, les erreurs, les conditions, le découpage du temps et le verdict de son budget. Les traces des cas plus lents que le p95 restent dans `bench/traces/perf/AAAA-MM-JJ/`. Le serveur annonce son temps de traitement dans l’en-tête `Server-Timing` de chaque réponse de l’API : c’est ce qui sépare le temps du serveur de l’attente réseau.

Pour une mise au point rapide, `PLI_PERF_ECHAUFFEMENT` et `PLI_PERF_REPETITIONS` réduisent le nombre de répétitions, et `PLI_PERF_TRACES` change le dossier des traces. L’option `--grep` de Playwright choisit les parcours :

```sh
PLI_PERF_ECHAUFFEMENT=1 PLI_PERF_REPETITIONS=3 bash bench/avec-greenmail.sh npm --prefix e2e run perf -- --grep recherche
```
