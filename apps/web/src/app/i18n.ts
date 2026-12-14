import { createInstance } from 'i18next';
import { initReactI18next } from 'react-i18next';
import { language } from './language.ts';
import type zh from './locales/zh.json';
import type { LanguageCode } from './language.ts';

type MessageKey = keyof typeof zh;
type Value = string | number | boolean | bigint | undefined | null;
// Vite 将 JSON 转为 JS 模块，直接由 Node 执行的测试才使用 JSON 导入属性。
const jsonOptions = import.meta.env?.MODE ? undefined : { with: { type: 'json' } };
const catalogs = {
  zh: () => import('./locales/zh.json', jsonOptions),
  'zh-tw': () => import('./locales/zh-tw.json', jsonOptions),
  en: () => import('./locales/en.json', jsonOptions),
  ja: () => import('./locales/ja.json', jsonOptions),
  ko: () => import('./locales/ko.json', jsonOptions),
} satisfies Record<LanguageCode, () => Promise<{ default: Record<MessageKey, string> }>>;
const { default: translation } = await catalogs[language]();

export const i18n = createInstance();
void i18n.use(initReactI18next).init({
  lng: language,
  load: 'currentOnly',
  lowerCaseLng: true,
  fallbackLng: false,
  keySeparator: false,
  initAsync: false,
  interpolation: { escapeValue: false },
  resources: { [language]: { translation } },
});

// 每个页面使用一种语言。菜单保存选择后重新加载当前地址。
export function t(key: MessageKey, ...values: Value[]): string {
  return i18n.t(
    key,
    Object.fromEntries(values.map((value, index) => [`arg${index}`, value ?? ''])),
  );
}
