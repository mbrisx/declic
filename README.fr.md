# Déclic

[English](README.md) · Français

App Android (Expo / React Native) pour piloter un Canon EOS M50 Mark II depuis le téléphone, en Wi-Fi, avec une IA.

- Commandes en langage naturel : "passe à f/4 et ISO 400, puis prends 3 photos". Le micro du clavier Android sert de dictée vocale.
- Mode auto par vision : l'IA regarde le live view à intervalle régulier et applique une consigne ("déclenche dès que quelqu'un sourit", "garde une exposition correcte").
- Live view, déclencheur manuel, mise au point en touchant le live view, et panneau de réglages manuel (tous les réglages exposés par le boîtier, autofocus, mise au point fine, vidéo) en touchant la barre des réglages.
- Galerie de la carte : vignettes, aperçu, copie vers l'album « Déclic » du téléphone (taille écran ou original), note, protection, suppression avec confirmation. Transfert automatique des nouvelles photos, désactivé par défaut (Réglages de l'app).
- Histogramme et niveau électronique en surimpression, état du boîtier (vues restantes, espace carte, température).
- Mi-course, pose longue (Bulb), time-lapse, mise à l'heure, auteur et copyright, bips, mise en veille.
- Live view fluide en option (flux continu du boîtier), avec retour automatique au mode image par image s'il se fige ou gêne les commandes.

L'interface suit la langue du téléphone : français, ou anglais pour toute autre langue.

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

Le plus simple : installer l'APK de la dernière release GitHub (« sources inconnues » à autoriser sur Android).

L'app utilise des modules natifs (`react-native-keyboard-controller`), elle ne tourne donc pas dans Expo Go. Pour construire l'APK soi-même :

```bash
npx eas-cli@latest build -p android --profile preview
```

ou, avec le SDK Android installé sur le PC : `npx expo run:android`.

## Tester sans l'appareil

```bash
npm run mock        # faux boîtier CCAPI sur le port 8080
```

Saisir l'IP du PC dans les réglages de l'app. Le faux boîtier répond aux réglages, au déclenchement, au live view (image fixe), à la galerie, aux événements et aux fonctions du boîtier.

```bash
npm test            # 28 tests du coeur contre le faux boîtier et une fausse API d'IA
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
| `list_photos` / `view_photo` | Liste les fichiers de la carte, regarde une photo |
| `send_to_phone` | Copie des photos dans l'album « Déclic » du téléphone |
| `rate_photo` | Note et protection d'une photo (pas de suppression par l'IA) |
| `get_histogram` / `get_level` | Histogramme du live view, inclinaison du boîtier |
| `shutter_half_press` / `shutter_release` | Déclencheur à mi-course |
| `long_exposure` | Pose longue en Bulb (mode M) |
| `start_timelapse` / `stop_timelapse` | Time-lapse avec intervalle, nombre et durée maximale |
| `camera_function` | Mise à l'heure, auteur, copyright, bips, extinction écran, mise en veille |

## Limites

- La molette de mode est physique : l'IA ne peut pas passer de Av à M. Un réglage non modifiable dans le mode courant est refusé avec un message clair.
- Pas de zoom motorisé avec les objectifs EF-M, pas d'allumage à distance.
- Le mode auto ne tourne que si l'app reste au premier plan (l'écran est maintenu allumé).
- Garde-fous du mode auto : nombre maximal de photos, durée maximale, arrêt après 4 erreurs consécutives. Chaque analyse est un appel payant à l'API.
- Développée et testée sur l'EOS M50 Mark II. Les autres boîtiers compatibles CCAPI devraient fonctionner pour l'essentiel, mais ne sont pas testés, et les instructions de l'IA citent le M50 Mark II.
- Sur le M50 Mark II, le mode AF (One-Shot ou Servo) se lit mais ne se change pas à distance.
- La pose longue exige le mode M et la vitesse sur Bulb. Le time-lapse s'arrête après 3 erreurs consécutives ou à la durée maximale.
- Les fichiers RAW copiés sur le téléphone ne s'affichent pas dans toutes les galeries Android.
- L'IA garde en mémoire les dernières images (6 par défaut, réglable dans Réglages). Les plus anciennes sont remplacées par une note qui lui dit comment les rouvrir, pour qu'elle ne les décrive pas de mémoire.
- L'IA ne peut pas supprimer de photos ni formater la carte. La suppression se fait depuis la galerie, avec confirmation.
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
src/core/timelapse.ts   time-lapse annulable
src/phone/save.ts       copie vers l'album du téléphone
src/ui/                 galerie, panneau de réglages, surimpressions, réglages de l'app
src/settings.ts         réglages (stockage chiffré)
mock/                   faux boîtier CCAPI
tests/                  tests du coeur
```

## Licence

Copyright (C) 2026 Menahem Bris

Ce programme est un logiciel libre, distribué sous la licence GNU Affero General Public License version 3 (AGPL-3.0-only). Voir [LICENSE](LICENSE).

Canon et EOS sont des marques de Canon Inc. Ce projet n'est ni affilié ni approuvé par Canon. Aucun fichier du kit Canon CCAPI (documentation, outil d'activation, exemples) n'est inclus dans ce dépôt.
