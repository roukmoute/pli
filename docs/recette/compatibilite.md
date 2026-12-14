# Compatibilité entre navigateurs

`make e2e-compat` passe le même parcours sur Chromium, Firefox et WebKit, chacun en 390 × 844 et en 1440 × 900 (`e2e/compat.config.mjs`). Deux comptes aux UID identiques y passent la session, la lettre piégée de ressources distantes, la pièce, le lien profond vers le fil de l’autre et le cache IndexedDB. Les six projets passent.

Versions de la dernière recette : Playwright 1.65.1, Chromium 156.0 (celui du système, que `bench/navigateur.mjs` choisit en premier), Firefox 159.0 et WebKit 27.2, le 14 décembre 2026, sur Debian 13.

## Écarts constatés

| Écart | Navigateurs | Conséquence | Traitement |
| --- | --- | --- | --- |
| Le cookie de session, marqué `Secure`, est refusé sur `http://127.0.0.1`. Chromium et Firefox tiennent l’adresse de bouclage pour sûre ; WebKit, comme Safari, ne l’accepte qu’en HTTPS. | WebKit, Safari | Sans HTTPS, la connexion aboutit mais chaque requête suivante répond 401 : la Réception ne paraît jamais. | Servir Pli en HTTPS, comme en production. La recette passe par un relais HTTPS local et un certificat jetable (`e2e/instance.mjs`). Un poste de développement en `http://127.0.0.1` ne peut pas se connecter avec Safari. |
| `isMobile` n’existe pas pour Firefox dans Playwright. | Firefox | Le projet `firefox-telephone` garde la taille 390 × 844 et le toucher, sans simuler un appareil mobile. | Accepté : la mise en page suit la largeur, pas l’agent utilisateur. Un passage manuel sur Chrome Android reste à faire. |
| La clé `interactive-widget` de la balise `viewport` est ignorée (« Viewport argument key "interactive-widget" not recognized and ignored »). | WebKit, Safari | Le clavier virtuel ne redimensionne pas la mise en page : le bas de la page peut passer sous lui. Non observé sur un appareil réel. | Accepté ici ; à vérifier à la main sur Safari iOS, avec la rédaction et le menu du bas ouverts. |

## Sans écart

- Images distantes : la lettre piégée ne déclenche aucune requête vers un autre domaine que celui de Pli, dans les trois moteurs. Le bouton « Afficher les images distantes de ce message » attend le choix de la personne.
- Pièces : le téléchargement garde le nom du fichier et son contenu à l’identique.
- Liens profonds : un fil d’un autre compte affiche « Ce fil est indisponible. » sans rien en montrer.
- Caches : `indexedDB.databases()` existe dans les trois moteurs. Après la déconnexion, plus aucun enregistrement ne contient de donnée du premier compte, et le second compte, sur le même navigateur, n’en trouve aucune.
- Session : après la déconnexion, l’ancien cookie répond 401.

## À vérifier par l’humain

Un passage manuel sur Safari iOS et Chrome Android : connexion, lecture d’une lettre aux images distantes, téléchargement d’une pièce, rédaction avec le clavier virtuel, déconnexion.
