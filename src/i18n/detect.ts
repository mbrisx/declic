// Importé en premier par index.ts : fixe la langue avant que l'app ne charge ses textes.
import { getLocales } from 'expo-localization';

import { setLanguage } from './index';

setLanguage(getLocales()[0]?.languageCode);
