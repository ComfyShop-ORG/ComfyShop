import { t } from '../../../app/i18n';

// 题材与画风的排列同时决定本地缩略图的位置。「其他」和「自定义」使用编辑图标。
export const genre = [
  t('tv.script.genre.0'),
  t('tv.script.genre.1'),
  t('tv.script.genre.2'),
  t('tv.script.genre.3'),
  t('tv.script.genre.4'),
  t('tv.script.genre.5'),
  t('tv.script.genre.6'),
  t('tv.script.genre.7'),
  t('tv.script.genre.8'),
  t('tv.script.genre.9'),
  t('tv.script.genre.10'),
  t('tv.script.genre.11'),
  t('tv.script.genre.12'),
  t('tv.script.genre.13'),
  t('tv.script.genre.14'),
];
const audience = [
  t('tv.script.audience.0'),
  t('tv.script.audience.1'),
  t('tv.script.audience.2'),
  t('tv.script.audience.3'),
  t('tv.script.audience.4'),
  t('tv.script.audience.5'),
];
const roles = [
  t('tv.script.roles.0'),
  t('tv.script.roles.1'),
  t('tv.script.roles.2'),
  t('tv.script.roles.3'),
  t('tv.script.roles.4'),
  t('tv.script.roles.5'),
  t('tv.script.roles.6'),
  t('tv.script.roles.7'),
  t('tv.script.roles.8'),
  t('tv.script.roles.9'),
  t('tv.script.roles.10'),
  t('tv.script.roles.11'),
  t('tv.script.roles.12'),
  t('tv.script.roles.13'),
  t('tv.script.roles.14'),
  t('tv.script.roles.15'),
  t('tv.script.roles.16'),
  t('tv.script.roles.17'),
  t('tv.script.roles.18'),
  t('tv.script.roles.19'),
  t('tv.script.roles.20'),
  t('tv.script.roles.21'),
  t('tv.script.roles.22'),
  t('tv.script.roles.23'),
  t('tv.script.roles.24'),
  t('tv.script.roles.25'),
];
const era = [
  t('tv.script.era.0'),
  t('tv.script.era.1'),
  t('tv.script.era.2'),
  t('tv.script.era.3'),
  t('tv.script.era.4'),
  t('tv.script.era.5'),
  t('tv.script.era.6'),
  t('tv.script.era.7'),
  t('tv.script.era.8'),
  t('tv.script.era.9'),
];
const hooks = [
  t('tv.script.hooks.0'),
  t('tv.script.hooks.1'),
  t('tv.script.hooks.2'),
  t('tv.script.hooks.3'),
  t('tv.script.hooks.4'),
  t('tv.script.hooks.5'),
  t('tv.script.hooks.6'),
  t('tv.script.hooks.7'),
  t('tv.script.hooks.8'),
  t('tv.script.hooks.9'),
  t('tv.script.hooks.10'),
  t('tv.script.hooks.11'),
  t('tv.script.hooks.12'),
  t('tv.script.hooks.13'),
  t('tv.script.hooks.14'),
  t('tv.script.hooks.15'),
  t('tv.script.hooks.16'),
  t('tv.script.hooks.17'),
  t('tv.script.hooks.18'),
  t('tv.script.hooks.19'),
  t('tv.script.hooks.20'),
  t('tv.script.hooks.21'),
  t('tv.script.hooks.22'),
  t('tv.script.hooks.23'),
  t('tv.script.hooks.24'),
  t('tv.script.hooks.25'),
  t('tv.script.hooks.26'),
  t('tv.script.hooks.27'),
  t('tv.script.hooks.28'),
  t('tv.script.hooks.29'),
  t('tv.script.hooks.30'),
];
export const styles = [
  t('tv.script.styles.0'),
  t('tv.script.styles.1'),
  t('tv.script.styles.2'),
  t('tv.script.styles.3'),
  t('tv.script.styles.4'),
  t('tv.script.styles.5'),
  t('tv.script.styles.6'),
  t('tv.script.styles.7'),
  t('tv.script.styles.8'),
  t('tv.script.styles.9'),
  t('tv.script.styles.10'),
  t('tv.script.styles.11'),
  t('tv.script.styles.12'),
  t('tv.script.styles.13'),
  t('tv.script.styles.14'),
  t('tv.script.styles.15'),
  t('tv.script.styles.16'),
  t('tv.script.styles.17'),
  t('tv.script.styles.18'),
  t('tv.script.styles.19'),
  t('tv.script.styles.20'),
  t('tv.script.styles.21'),
];
export const structures = [
  t('tv.script.structures.0'),
  t('tv.script.structures.1'),
  t('tv.script.structures.2'),
  t('tv.script.structures.3'),
  t('tv.script.structures.4'),
  t('tv.script.structures.5'),
  t('tv.script.structures.6'),
  t('tv.script.structures.7'),
];
export const fields = [
  { key: 'audience', title: t('tv.scriptAudience'), limit: 2, values: audience },
  { key: 'roles', title: t('tv.scriptRoles'), limit: 5, values: roles },
  { key: 'era', title: t('tv.scriptEra'), limit: 2, values: era },
  { key: 'hooks', title: t('tv.scriptHooks'), limit: 3, values: hooks },
] as const;
export type Settings = Record<(typeof fields)[number]['key'], string[]> & {
  primary: string;
  fusion?: string;
  primaryText: string;
  fusionText: string;
  style?: string;
  styleText: string;
  reference?: string;
  episodes: number;
  structure?: string;
};
export const defaults: Settings = {
  primary: genre[0],
  primaryText: '',
  fusionText: '',
  audience: [],
  roles: [],
  era: [],
  hooks: [],
  styleText: '',
  episodes: 20,
};
export const presets: { name: string; settings: Settings }[] = [
  {
    name: t('tv.scriptPreset1'),
    settings: {
      ...defaults,
      primary: genre[0],
      audience: [audience[0]],
      roles: [roles[18], roles[5]],
      era: [era[2]],
      hooks: [hooks[0], hooks[1], hooks[11]],
      style: styles[19],
      episodes: 90,
    },
  },
  {
    name: t('tv.scriptPreset2'),
    settings: {
      ...defaults,
      primary: genre[1],
      fusion: genre[12],
      audience: [audience[1]],
      roles: [roles[1], roles[3]],
      era: [era[1]],
      hooks: [hooks[12], hooks[13]],
      style: styles[3],
      episodes: 15,
    },
  },
  {
    name: t('tv.scriptPreset3'),
    settings: {
      ...defaults,
      primary: genre[7],
      audience: [audience[0]],
      roles: [roles[0], roles[4]],
      era: [era[3]],
      hooks: [hooks[2], hooks[3]],
      style: styles[13],
      episodes: 70,
    },
  },
  {
    name: t('tv.scriptPreset4'),
    settings: {
      ...defaults,
      primary: genre[13],
      audience: [audience[2]],
      roles: [roles[0], roles[4]],
      era: [era[2], era[0]],
      hooks: [hooks[16], hooks[17], hooks[18]],
      style: styles[21],
      episodes: 1,
    },
  },
  {
    name: t('tv.scriptPreset5'),
    settings: {
      ...defaults,
      primary: genre[2],
      audience: [audience[1]],
      roles: [roles[14], roles[12], roles[7]],
      era: [era[0]],
      hooks: [hooks[5], hooks[4], hooks[9]],
      style: styles[4],
      episodes: 70,
    },
  },
  {
    name: t('tv.scriptPreset6'),
    settings: {
      ...defaults,
      primary: genre[4],
      audience: [audience[2]],
      roles: [roles[0]],
      era: [era[1]],
      hooks: [hooks[14], hooks[15]],
      style: styles[11],
      episodes: 35,
    },
  },
  {
    name: t('tv.scriptPreset7'),
    settings: {
      ...defaults,
      primary: genre[6],
      audience: [audience[1]],
      roles: [roles[2], roles[8]],
      era: [era[1]],
      hooks: [hooks[6], hooks[20]],
      style: styles[3],
      episodes: 70,
    },
  },
  {
    name: t('tv.scriptPreset8'),
    settings: {
      ...defaults,
      primary: genre[0],
      fusion: genre[2],
      audience: [audience[1]],
      roles: [roles[0], roles[11]],
      era: [era[2]],
      hooks: [hooks[7], hooks[1]],
      style: styles[15],
      episodes: 70,
    },
  },
];
export const other = genre.at(-1)!;
export const custom = styles[0];
export const auto = t('tv.scriptAuto');

export function choiceLabel(items: string[]) {
  return items.join('、') || auto;
}
export function styleLabel(s: Settings) {
  return s.style === custom ? s.styleText.trim() || custom : s.style || auto;
}
export function structureLabel(s: Settings) {
  return [t('tv.scriptCount', s.episodes), s.structure].filter(Boolean).join(' · ');
}

export function scriptRequest(s: Settings, requirements: string) {
  const reference = s.style === custom ? s.reference : undefined;
  const subject = (name: string, text: string) => (name === other ? text.trim() || auto : name);
  const line = (label: string, value: string) => `${label} · ${value}`;
  const note = requirements.trim();
  const text = [
    t('tv.scriptRequest'),
    line(t('tv.scriptGenre'), subject(s.primary, s.primaryText)),
    s.fusion && line(t('tv.scriptFuse'), subject(s.fusion, s.fusionText)),
    ...fields.map(({ key, title }) => line(title, choiceLabel(s[key]))),
    line(t('tv.scriptStyle'), styleLabel(s)),
    reference && t('tv.scriptReference'),
    line(t('tv.scriptStructure'), structureLabel(s)),
    note && line(t('tv.scriptRequirements'), note),
  ]
    .filter(Boolean)
    .join('\n');
  return { text, reference };
}
