This is an Expo/React Native mobile application. Prioritize mobile-first patterns, performance, and cross-platform compatibility.

## Expo has changed — do not trust your training data

Expo ships breaking changes every SDK release. APIs you remember are likely renamed, moved, or removed. Before writing any code that touches an Expo, EAS, or React Native API:

1. Read the major version of the `expo` package in `package.json`.
2. Fetch the matching versioned docs: `https://docs.expo.dev/versions/v<major>.0.0/`
3. For anything else, fetch https://docs.expo.dev/llms.txt — an index of all Expo docs with corrections to common LLM misconceptions. Follow its links to the specific page you need; never answer from memory.

## Commands

Use `bunx` instead of `npx` if the project uses bun (`bun.lock` present).

```bash
npx expo install <package>  # ALWAYS use instead of npm/yarn/pnpm/bun add — resolves SDK-compatible versions
npx expo start              # start the dev server
npx expo lint               # lint
npx tsc --noEmit            # typecheck
npx expo-doctor             # diagnose dependency and config issues
npx expo install --fix      # fix incompatible package versions
```

Run lint and typecheck before declaring any task done.

## Navigation & Routing

- Use **Expo Router** for all navigation. Routes live in `src/app/` — every file there is a screen, `_layout.tsx` files define navigators. Keep non-route code (components, hooks, utils) outside `src/app/`.
- Import `Link`, `router`, and `useLocalSearchParams` from `expo-router`.
- Docs: https://docs.expo.dev/router/introduction.md

## Building with EAS

Use EAS to build, sign, and submit the app in the cloud (`eas build`, `eas submit`) and to ship over-the-air updates (`eas update`) — no local Xcode or Android Studio required. Run EAS CLI as `bunx eas-cli <command>` in Bun projects, or `npx eas-cli@latest <command>` otherwise; substitute that for bare `eas` in docs examples.
Docs: https://docs.expo.dev/eas/index.md

## Rules

- If `ios/` and `android/` directories do not exist, they are generated (Continuous Native Generation). Never create or edit them by hand — configure native behavior in `app.json` and config plugins.
- Expo Go only includes its bundled native modules. After adding a library with native code, the app needs a development build: `npx expo run:ios|android` locally, or `eas build --profile development`.
- Prefer recommended Expo modules over third-party libraries, and check your available skills before adding dependencies. Docs: https://docs.expo.dev/versions/latest/index.md

## Clavier (Android edge-to-edge)

Problème déjà rencontré sur Beitly puis sur Déclic : sur Android, les apps Expo sont edge-to-edge, la fenêtre ne se redimensionne plus quand le clavier s'ouvre, et le `KeyboardAvoidingView` de React Native laisse le champ de saisie sous le clavier.

- Utiliser `react-native-keyboard-controller` (installé avec `npx expo install`, avec `react-native-reanimated` et `react-native-worklets`) : `KeyboardProvider` à la racine, son `KeyboardAvoidingView` (`behavior="padding"`) autour des écrans avec une zone de saisie en bas, et `KeyboardAwareScrollView` pour les formulaires.
- Si l'écran contient des blocs de hauteur fixe (live view, image, barre), le `KeyboardAvoidingView` ne suffit pas : quand l'espace restant est plus petit que ces blocs, le champ déborde sous le clavier. Mettre alors la barre de saisie dans un `KeyboardStickyView` (`offset={{ closed: 0, opened: insets.bottom }}`, fond opaque) : elle suit le clavier quelle que soit la mise en page.
- Ne pas combiner avec `softwareKeyboardLayoutMode: "pan"`.
- Le module ne tourne pas dans Expo Go : tester sur un build (APK EAS ou development build).
- Avant de livrer un écran avec un champ texte, vérifier qu'il reste visible clavier ouvert, en bas d'écran comme dans les modales.
