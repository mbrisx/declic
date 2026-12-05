/**
 * Traductions de l'interface. Le texte français sert de clé : t('Réglages') renvoie « Settings » en anglais.
 * Les paramètres s'écrivent {0}, {1}… : t('{0} photos restantes', n).
 * Ce module ne dépend pas de React Native (il sert aussi dans les tests Node) : la langue est fixée au démarrage
 * par ./detect, avant le chargement de l'app, pour que les textes définis au niveau des modules soient traduits.
 */
import { en } from './en';

export type Lang = 'fr' | 'en';
let lang: Lang = 'fr';

/** Français si la langue du téléphone est le français, anglais sinon. */
export function setLanguage(code: string | null | undefined): void {
  lang = (code ?? '').toLowerCase().startsWith('fr') ? 'fr' : 'en';
}

export function language(): Lang {
  return lang;
}

export function t(key: string, ...args: unknown[]): string {
  const text = lang === 'en' ? (en[key] ?? key) : key;
  return args.length ? text.replace(/\{(\d+)\}/g, (_, i: string) => String(args[Number(i)])) : text;
}
