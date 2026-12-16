# Cache partagé et hub temps réel : décision

**Décision du 16 décembre 2026 : Pli garde son service unique.** Le flux SSE direct d’Axum reste le seul canal temps réel, sans Mercure ni Redis. Le code d’essai est retiré ; il reste dans l’historique (voir « Rejouer l’essai »). Cette décision est à valider par le propriétaire.

## La question

Le cahier des charges (tableau des caches, ligne « Redis et Mercure ») demande de décider sur un essai, pas par défaut. Mercure externaliserait les connexions temps réel et leurs abonnements privés. Redis garderait des lectures coûteuses relues par plusieurs instances, et relierait ces instances. Pli fonctionne aujourd’hui ainsi : un crochet SQLite signale chaque révision validée par un canal en mémoire. Chaque flux SSE se réveille, filtre son compte et lit les annonces dans le journal durable des révisions (`change_revisions`). `GET /api/v1/changes?depuis=` rattrape tout ce qui a été manqué.

## Hypothèse de charge

Une instance personnelle : trois boîtes, deux appareils connectés par boîte, soit six flux, et cinq changements par seconde. Ce débit couvre un tri rapide pendant l’import du nouveau courrier. Une charge haute, pour voir la tendance : dix appareils par boîte (trente flux) et vingt changements par seconde.

## Protocole

`bench/essai-diffusion.mjs` lance chaque configuration sur une base neuve, contre le GreenMail du banc. Les trois configurations suivent le même calendrier : chaque boîte à son tour, ses fils en rotation, une étoile ajoutée puis retirée par `POST /api/v1/operations`.

- **SSE direct (référence)** : une instance ; chaque appareil suit `/api/v1/events`.
- **Hub Mercure** (`dunglas/mercure:v1.1.8`, historique BoltDB) : le service publie chaque révision sur un sujet privé par compte ; chaque appareil demande `GET /api/v1/diffusion`, un jeton `at+jwt` limité à son compte, puis suit le hub.
- **Redis, deux instances** (`redis:8.12.2-alpine`) : la première instance écrit et publie chaque révision sur Redis Pub/Sub ; la seconde, sur la même base et sans synchronisation, la relaie à ses flux SSE et garde `/v1/changes` dans Redis, par compte, point de départ et révisions.

La mesure va de l’envoi de l’écriture à l’objet visible chez chaque appareil : l’annonce reçue, puis `/v1/changes` qui montre le fil dans son nouvel état. Le rendu du navigateur est le même dans les trois configurations ; il n’est pas compté. Binaire `--release`, Node 24, sur la machine de développement.

## Résultats

Essai du 16 décembre 2026, au commit `826a91a`, en deux tours : chaque tour reprend les trois configurations dans le même ordre, et l’écart entre tours donne la part du bruit. Machine : AMD Ryzen 9 8945HS, 16 cœurs, 61 Gio. Elle n’était pas au repos : charge moyenne de 9,9 au départ, juste après la compilation, et de 3,2 à la fin ; les conteneurs d’un autre projet redémarraient en boucle (13 à 15).

| Charge | Configuration | Tour | Flux | Débit | Médiane | p95 | Max | Objets jamais vus | `/v1/changes` p95 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| personnelle | SSE direct (référence) | 1 | 6 | 5/s | 10,6 ms | 13,5 ms | 21,1 ms | 0 | 1,3 ms |
| personnelle | SSE direct (référence) | 2 | 6 | 5/s | 10,7 ms | 84,7 ms | 250,3 ms | 0 | 1,1 ms |
| personnelle | Hub Mercure | 1 | 6 | 5/s | 13,4 ms | 18,5 ms | 25,7 ms | 0 | 2,1 ms |
| personnelle | Hub Mercure | 2 | 6 | 5/s | 12,8 ms | 17,6 ms | 22,5 ms | 0 | 1,1 ms |
| personnelle | Redis, deux instances | 1 | 6 | 5/s | 11,2 ms | 14,1 ms | 19,2 ms | 0 | 1,4 ms |
| personnelle | Redis, deux instances | 2 | 6 | 5/s | 11,1 ms | 14,4 ms | 33,6 ms | 0 | 1,3 ms |
| haute | SSE direct (référence) | 1 | 30 | 20/s | 10,9 ms | 15,3 ms | 42,7 ms | 0 | 1,9 ms |
| haute | SSE direct (référence) | 2 | 30 | 20/s | 10,6 ms | 14,1 ms | 74,5 ms | 0 | 1,4 ms |
| haute | Hub Mercure | 1 | 30 | 20/s | 12,7 ms | 17,4 ms | 23,3 ms | 0 | 2,1 ms |
| haute | Hub Mercure | 2 | 30 | 20/s | 12,5 ms | 17,2 ms | 24,9 ms | 0 | 2,0 ms |
| haute | Redis, deux instances | 1 | 30 | 20/s | 11,2 ms | 18,7 ms | 3 613,1 ms | 0 | 1,7 ms |
| haute | Redis, deux instances | 2 | 30 | 20/s | 11,0 ms | 314,5 ms | 3 610,7 ms | 0 | 1,4 ms |

Chaque ligne compte toutes les paires (changement, appareil du compte) : 600 mesures à la charge personnelle, 6 000 à la charge haute. Le cache Redis de `/v1/changes` sert 17 puis 5 lectures sur 600 à la charge personnelle, 5 382 puis 5 417 sur 6 000 à la charge haute.

Un premier essai, le 14 décembre, sur un seul tour et une machine plus chargée, donnait le même ordre : médianes de 17 à 30 ms, p95 de 40 à 222 ms, et déjà 3,6 s au maximum pour Redis sous la charge haute.

## Portée privée et reprise

Chaque essai vérifie que :
- aucun appareil ne reçoit l’annonce d’un autre compte ;
- avec Mercure, un abonné qui demande le sujet d’un autre compte, avec son propre jeton, ne reçoit rien, et un abonnement sans jeton est refusé ;
- un appareil coupé pendant cinq changements les retrouve tous à sa reconnexion : par le journal des révisions pour le SSE et Redis, et aussi par l’historique du hub pour Mercure (`Last-Event-ID`) ;
- avec Redis, un message publié pendant la coupure de l’abonnement de la seconde instance est perdu (Pub/Sub distribue au plus une fois) : l’objet n’apparaît qu’au changement suivant, que le journal des révisions rattrape.

Aux deux tours :

| Configuration | Annonces d’un autre compte | Abonné au sujet d’un autre compte | Abonnement sans jeton | Reprise : fils retrouvés | Message Redis publié pendant la coupure |
| --- | ---: | ---: | --- | --- | --- |
| SSE direct (référence) | 0 | — | — | 5 sur 5 | — |
| Hub Mercure | 0 | 0 événement | refusé (401) | 5 sur 5 | — |
| Redis, deux instances | 0 | — | — | 5 sur 5 | perdu, puis rattrapé au changement suivant |

Le hub rejoue ce qui suit le dernier identifiant reçu : les cinq événements manqués au premier tour, mais 318 au second. Son historique persiste d’un tour à l’autre, sur des sujets qui reprennent les mêmes numéros de compte ; la cause exacte de ce surplus n’est pas établie. Il ne change pas la reprise : le journal des révisions retrouve les cinq fils dans tous les cas.

## Coût d’exploitation

Mesuré pendant l’essai, puis estimé pour une installation réelle :

| Composant | Mémoire | Processeur |
| --- | ---: | ---: |
| Hub Mercure | 74 Mio | 0,01 % |
| Redis | 39 Mio | 2,95 % |
| Pli, SSE direct | 24 à 25 Mio ; 37 à 41 Mio en charge haute | — |
| Pli, avec Mercure | 22 Mio ; 32 à 33 Mio en charge haute | — |
| Pli, deux instances avec Redis | 22 + 18 Mio ; 23 + 26 Mio en charge haute | — |

La mémoire des conteneurs est relevée par `docker stats` à la fin de l’essai ; celle de Pli est sa mémoire résidente à la fin de chaque configuration.

- **SSE direct** : rien de plus à exploiter. Pli tient lui-même ses connexions, quelques dizaines de kilo-octets chacune, et vérifie la session de chaque flux là où il l’a ouverte.
- **Mercure** : un service de plus, exposé au navigateur sous une adresse publique en TLS. Il faut gérer deux clés (publication et abonnement) et un émetteur de confiance, et Pli doit fabriquer un jeton d’abonnement par session. Un `EventSource` ne peut pas envoyer d’en-tête `Authorization` : il faut un cookie posé sur un domaine commun au webmail et au hub, ou un client SSE par `fetch` dans le navigateur. L’historique BoltDB demande un volume à garder. Si le hub tombe, le temps réel s’arrête, alors que le service continue de répondre.
- **Redis** : un service de plus, à protéger (adresse locale, mot de passe ou TLS) et à borner en mémoire. Surtout, il n’a de sens qu’avec plusieurs instances. Or ces instances partagent ici un fichier SQLite sur la même machine : rien n’est gagné en disponibilité. Répartir Pli sur plusieurs machines demanderait d’abord une base partagée, hors du champ de cette carte.

## Pourquoi garder le service unique

- **Latence.** Le SSE direct reste le plus rapide et le plus régulier : 10,6 à 10,9 ms de médiane et 13,5 à 15,3 ms au p95, hors un tour où la machine a pesé (84,7 ms au p95). Mercure ajoute 2 à 3 ms à la médiane, le passage par le hub, avec des tours très proches. Redis égale le SSE direct à la charge personnelle. Sous la charge haute, en revanche, certains objets arrivent avec retard : 314,5 ms au p95 du second tour, et 3,6 s au maximum aux deux tours, comme le 14 décembre. Ce retard revient à l’identique d’un essai à l’autre : il tient à la configuration Redis, pas au bruit de la machine. Aucun composant ne fait gagner de temps.
- **Portée privée.** Le SSE direct vérifie la portée là où la session est authentifiée. Mercure la confie aux revendications d’un jeton que Pli fabrique : juste dans l’essai, mais c’est un second endroit à garder exact. Redis demande le même soin pour ses clés, qui portent le compte.
- **Reprise.** Dans les trois configurations, le rattrapage repose sur le journal durable des révisions (`/v1/changes?depuis=`). L’historique de Mercure rejoue bien les événements manqués, mais il n’est pas la référence. Redis Pub/Sub perd un message publié pendant une coupure : l’objet n’apparaît qu’au changement suivant du compte.
- **Exploitation.** Chaque composant ajoute un service à surveiller, des secrets à garder et une panne possible, sans gain mesurable à l’échelle d’une instance personnelle.

## Ce qui ferait revoir la décision

- Plusieurs instances du service derrière un répartiteur : il faudrait alors une base partagée, que SQLite ne donne pas, et une diffusion entre instances. Redis y reprendrait sa place, avec le journal des révisions pour le rattrapage.
- Des milliers de connexions temps réel par instance, au-delà de ce qu’une instance personnelle connaît : Mercure déchargerait alors le service des connexions longues.

## Rejouer l’essai

Le code d’essai vit au commit `826a91a` (option `WEBMAIL_DIFFUSION`, désactivée par défaut) :

```sh
git checkout 826a91a
cargo build --release --manifest-path server/Cargo.toml --bin webmail-server
PLI_ESSAI_TOURS=2 COMPOSE_PROFILES=diffusion bash bench/avec-greenmail.sh node bench/essai-diffusion.mjs
```

Les résultats vont dans `target/essai-diffusion/resultats.json`.
