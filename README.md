# Déclic

App Android (Expo / React Native) pour piloter un Canon EOS M50 Mark II depuis le téléphone, en Wi-Fi, avec une IA.

- Commandes en langage naturel : "passe à f/4 et ISO 400, puis prends 3 photos". Le micro du clavier Android sert de dictée vocale.
- Mode auto par vision : l'IA regarde le live view à intervalle régulier et applique une consigne ("déclenche dès que quelqu'un sourit", "garde une exposition correcte").
- Live view, déclencheur manuel, mise au point en touchant le live view, et panneau de réglages manuel (tous les réglages exposés par le boîtier, autofocus, mise au point fine, vidéo) en touchant la barre des réglages.

Le téléphone parle directement au boîtier (Camera Control API de Canon, HTTP) et à l'API Anthropic. Aucun serveur intermédiaire.

## Prérequis

1. **Activer la CCAPI sur le boîtier** (une seule fois), avec l'outil du paquet CCAPI de Canon :
   - PC connecté à Internet, boîtier relié en USB puis allumé.
   - Lancer `CCAPI Activation Tool.exe`, cliquer sur **Execute Activation**, accepter, puis quitter.
   - Éteindre le boîtier et débrancher. L'entrée **Camera Control API** apparaît dans les réglages Wi-Fi.
2. **Mettre le boîtier et le téléphone sur le même réseau, avec Internet pour le téléphone.**
   - À la maison : les deux sur la box.
   - En extérieur : partage de connexion du téléphone, le boîtier rejoint ce point d'accès.
   - Le mode où le téléphone rejoint le Wi-Fi créé par le boîtier ne convient pas : le téléphone n'aurait plus Internet pour l'IA.
3. Sur le boîtier : réglages Wi-Fi, **Camera Control API**, **Add connection**, **Add with wizard**, choisir le réseau, IP automatique. L'écran affiche l'URL de la CCAPI, du type `http://192.168.1.50:8080/ccapi` : IP et port à saisir dans l'app. Les fois suivantes : **Connect**.
4. **Clé API Anthropic** (console.anthropic.com), à saisir dans les réglages de l'app.

## Lancer l'app

Essai rapide avec Expo Go (téléphone et PC sur le même Wi-Fi) :

```bash
npm install
npx expo start
```

APK autonome :

```bash
npx eas-cli@latest build -p android --profile preview
```

ou, avec le SDK Android installé sur le PC : `npx expo run:android`.

## Tester sans l'appareil

```bash
npm run mock        # faux boîtier CCAPI sur le port 8080
```

Saisir l'IP du PC dans les réglages de l'app. Le faux boîtier répond aux réglages, au déclenchement, au live view (image fixe) et à la lecture de la dernière photo.

```bash
npm test            # 16 tests du coeur contre le faux boîtier et une fausse API d'IA
npm run typecheck
```

## Ce que l'IA peut faire

| Outil | Effet |
| --- | --- |
| `get_camera_status` | Mode, batterie, objectif, réglages et valeurs acceptées |
| `set_setting` | Ouverture, vitesse, ISO, correction d'exposition, balance des blancs, AF, etc. |
| `take_photo` | Déclenchement, rafale lente de 1 à 10 photos |
| `look_live_view` | L'IA voit l'image du viseur |
| `review_last_photo` | L'IA voit la dernière photo de la carte |
| `focus` | Autofocus ou déplacement manuel de la mise au point |
| `get_detail_settings` / `set_detail_setting` | Réglages détaillés : décalage de balance des blancs, paramètres des styles d'image, qualité d'image, son |
| `focus_on_point` | Place le collimateur AF sur un sujet repéré dans le live view, puis autofocus |
| `record_video` | Début et fin d'enregistrement |
| `start_auto_mode` / `stop_auto_mode` | Mode auto par vision |

## Limites

- La molette de mode est physique : l'IA ne peut pas passer de Av à M. Un réglage non modifiable dans le mode courant est refusé avec un message clair.
- Pas de zoom motorisé avec les objectifs EF-M, pas d'allumage à distance.
- Le mode auto ne tourne que si l'app reste au premier plan (l'écran est maintenu allumé).
- Garde-fous du mode auto : nombre maximal de photos, durée maximale, arrêt après 4 erreurs consécutives. Chaque analyse est un appel payant à l'API.
- Les routes utilisées ont été vérifiées contre la référence officielle Canon (CCAPI Reference v1.4.0, table de l'EOS M50 Mark II), et le faux boîtier annonce les mêmes. L'app n'a pas encore tourné sur le boîtier réel.
- Sur le M50 Mark II, le mode AF (One-Shot ou Servo) se lit mais ne se change pas à distance.
- Si un compte est défini dans le menu Camera Control API du boîtier, la CCAPI exige une authentification que l'app ne gère pas.

## Organisation du code

```
App.tsx                 écran principal
src/core/ccapi.ts       client de la Camera Control API
src/core/liveview.ts    boucle de live view partagée
src/core/llm.ts         appel à l'API Messages d'Anthropic
src/core/tools.ts       outils exposés à l'IA
src/core/agent.ts       commandes en langage naturel
src/core/autopilot.ts   mode auto par vision
src/settings.ts         réglages (stockage chiffré)
mock/                   faux boîtier CCAPI
tests/                  tests du coeur
```
