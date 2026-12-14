import { t } from './i18n.ts';
import { useContext, useRef, useState } from 'react';
import type { Ref } from 'react';
import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronRightIcon,
  DownloadIcon,
  GearIcon,
  GlobeIcon,
  MinusIcon,
  MoonIcon,
  PlusIcon,
  ResetIcon,
  SunIcon,
} from '@radix-ui/react-icons';
import {
  isMasonryDensity,
  MasonryDensityContext,
  masonryDensityLevels,
} from '@comfyshop/media/density';
import type { MasonryDensity } from '@comfyshop/media/density';
import { radius, space } from '@comfyshop/tokens';
import { DropdownMenu, IconButton, TrackSlider } from '@comfyshop/ui';
import {
  maxCustomRadius,
  readGlassStrength,
  rememberDisplayPreference,
  setCustomRadius,
  setGlassStrength,
  useCustomRadius,
} from './display-preferences';
import type { DisplayToggle } from './display-preferences';
import { chooseLanguage, language, menuLanguages } from './language';
import { useMediaQuery } from './use-media-query';

const focusMenuItem = (item: HTMLDivElement | null) => item?.focus();

export function HeaderPreferences({
  install,
  installOpen,
  installTrigger,
}: {
  install?: () => void;
  installOpen?: boolean;
  installTrigger?: Ref<HTMLButtonElement>;
}) {
  const compact = useMediaQuery('(max-width: 760px), (max-width: 1000px) and (pointer: coarse)');
  const [theme, setTheme] = useState(() =>
    document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
  );
  const nextTheme = theme === 'dark' ? 'light' : 'dark';

  function toggleTheme() {
    document.documentElement.dataset.theme = nextTheme;
    document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', nextTheme);
    setTheme(nextTheme);
    rememberDisplayPreference('theme', nextTheme);
  }

  const themeLabel =
    nextTheme === 'light' ? t('themeToggle.switchToLightMode') : t('themeToggle.switchToDarkMode');
  const languageItems =
    menuLanguages.length > 1 &&
    menuLanguages.map(([code, target]) => (
      <DropdownMenu.Item
        className="ui-menu-item"
        key={code}
        lang={target.locale}
        aria-current={code === language ? 'true' : undefined}
        onSelect={() => chooseLanguage(code)}
      >
        {target.label}
      </DropdownMenu.Item>
    ));

  if (compact)
    return (
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <IconButton ref={installTrigger} size="normal" label={t('app.displayPreferences')}>
            <GearIcon />
          </IconButton>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            className="ui-menu"
            sideOffset={8}
            align="end"
            onCloseAutoFocus={(event) => {
              if (installOpen) event.preventDefault();
            }}
          >
            <DropdownMenu.Item className="ui-menu-item" onSelect={toggleTheme}>
              {themeLabel}
            </DropdownMenu.Item>
            {languageItems && (
              <DropdownMenu.Group aria-label={t('app.language')}>
                {languageItems}
              </DropdownMenu.Group>
            )}
            {install && (
              <DropdownMenu.Item className="ui-menu-item" onSelect={install}>
                {t('browserApp.install')}
              </DropdownMenu.Item>
            )}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    );

  return (
    <>
      <IconButton size="normal" label={themeLabel} onClick={toggleTheme}>
        {nextTheme === 'light' ? <SunIcon /> : <MoonIcon />}
      </IconButton>
      {install && (
        <IconButton ref={installTrigger} label={t('browserApp.install')} onClick={install}>
          <DownloadIcon />
        </IconButton>
      )}
      {languageItems && (
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <IconButton size="normal" label={t('app.language')}>
              <GlobeIcon />
            </IconButton>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="ui-menu" sideOffset={8} align="end">
              {languageItems}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      )}
    </>
  );
}

export function DisplayPreferenceItem({
  preference,
  label,
}: {
  preference: DisplayToggle;
  label: string;
}) {
  const [enabled, setEnabled] = useState(
    () => document.documentElement.dataset[preference] === 'on',
  );

  function changePreference(checked: boolean) {
    const value = checked ? 'on' : 'off';
    document.documentElement.dataset[preference] = value;
    setEnabled(checked);
    rememberDisplayPreference(preference, value);
  }

  return (
    <DropdownMenu.CheckboxItem
      className="ui-menu-item"
      checked={enabled}
      onCheckedChange={changePreference}
    >
      {label}
      <DropdownMenu.ItemIndicator>
        <CheckIcon aria-hidden="true" />
      </DropdownMenu.ItemIndicator>
    </DropdownMenu.CheckboxItem>
  );
}

export function GlassStrengthPreferenceItem() {
  const [strength, setStrength] = useState(readGlassStrength);
  const item = useRef<HTMLDivElement>(null);
  const slider = useRef<HTMLSpanElement>(null);
  const label = t('app.experimentalGlassStrength');
  const percent = `${strength}%`;

  return (
    <DropdownMenu.Item
      ref={item}
      className="ui-menu-item account-glass-strength"
      aria-label={label}
      textValue={label}
      onSelect={(event) => {
        event.preventDefault();
        slider.current?.focus({ preventScroll: true });
      }}
      onPointerMove={(event) => {
        if (document.activeElement === slider.current) event.preventDefault();
      }}
    >
      <span className="account-glass-heading">
        <span>{label}</span>
        <output aria-hidden="true">{percent}</output>
      </span>
      <TrackSlider
        ref={slider}
        label={label}
        min={0}
        max={100}
        value={strength}
        onValueChange={(value) => {
          setStrength(value);
          setGlassStrength(value);
          rememberDisplayPreference('glass', String(value));
        }}
        thumbProps={{
          'aria-valuetext': percent,
          onKeyDown: (event) => {
            if (event.key !== 'Tab') return;
            event.preventDefault();
            item.current?.focus({ preventScroll: true });
          },
        }}
      />
    </DropdownMenu.Item>
  );
}

export function RadiusPreferenceItem() {
  const customRadius = useCustomRadius();
  const pixels = Number.parseFloat(customRadius || radius.default);
  const label = t('app.experimentalRadius');

  function choose(event: Event, next: number | null) {
    event.preventDefault();
    setCustomRadius(next === null ? null : `${next}px`);
  }

  return (
    <DropdownMenu.Group className="account-radius" aria-label={label}>
      <span aria-hidden="true">{label}</span>
      <div className="account-radius-controls">
        <DropdownMenu.Item
          asChild
          disabled={pixels <= 0}
          onSelect={(event) => choose(event, Math.ceil(pixels) - 1)}
        >
          <IconButton label={t('app.decreaseRadius')}>
            <MinusIcon aria-hidden="true" />
          </IconButton>
        </DropdownMenu.Item>
        <output className="account-radius-value muted">{pixels} px</output>
        <DropdownMenu.Item
          asChild
          disabled={pixels >= maxCustomRadius}
          onSelect={(event) => choose(event, Math.floor(pixels) + 1)}
        >
          <IconButton label={t('app.increaseRadius')}>
            <PlusIcon aria-hidden="true" />
          </IconButton>
        </DropdownMenu.Item>
        <DropdownMenu.Item
          asChild
          disabled={!customRadius}
          onSelect={(event) => choose(event, null)}
        >
          <IconButton label={t('app.radiusDefault')}>
            <ResetIcon aria-hidden="true" />
          </IconButton>
        </DropdownMenu.Item>
      </div>
    </DropdownMenu.Group>
  );
}

export function MasonryDensityPreferenceItem({
  onChange,
  onOpenPanel,
  restoreFocus = false,
}: {
  onChange: (density: MasonryDensity) => void;
  onOpenPanel?: () => void;
  restoreFocus?: boolean;
}) {
  const label = t('app.experimentalMasonryDensity');
  if (onOpenPanel) {
    return (
      <DropdownMenu.Item
        ref={restoreFocus ? focusMenuItem : undefined}
        className="ui-menu-item"
        aria-haspopup="menu"
        onSelect={(event) => {
          event.preventDefault();
          onOpenPanel();
        }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowRight') return;
          event.preventDefault();
          onOpenPanel();
        }}
      >
        <span>{label}</span>
        <ChevronRightIcon aria-hidden="true" />
      </DropdownMenu.Item>
    );
  }

  return (
    <DropdownMenu.Sub>
      <DropdownMenu.SubTrigger className="ui-menu-item">
        <span>{label}</span>
        <ChevronRightIcon aria-hidden="true" />
      </DropdownMenu.SubTrigger>
      <DropdownMenu.Portal>
        <DropdownMenu.SubContent
          className="ui-menu account-density-menu"
          sideOffset={Number.parseFloat(space['2'])}
          collisionPadding={8}
        >
          <MasonryDensityOptions onChange={onChange} />
        </DropdownMenu.SubContent>
      </DropdownMenu.Portal>
    </DropdownMenu.Sub>
  );
}

export function MasonryDensityOptions({
  onChange,
  onBack,
}: {
  onChange: (density: MasonryDensity) => void;
  onBack?: () => void;
}) {
  const density = useContext(MasonryDensityContext);
  return (
    <>
      {onBack && (
        <DropdownMenu.Item
          className="ui-menu-item account-density-back"
          ref={focusMenuItem}
          aria-label={t('app.backToAccountMenu')}
          onSelect={(event) => {
            event.preventDefault();
            onBack();
          }}
        >
          <ArrowLeftIcon aria-hidden="true" />
          <span>{t('app.experimentalMasonryDensity')}</span>
        </DropdownMenu.Item>
      )}
      <DropdownMenu.RadioGroup
        value={density}
        onValueChange={(value) => {
          if (isMasonryDensity(value)) onChange(value);
        }}
      >
        {masonryDensityLevels.map((item) => (
          <DropdownMenu.RadioItem className="ui-menu-item" key={item} value={item}>
            <span>{t(`app.masonryDensity.${item}`)}</span>
            <DropdownMenu.ItemIndicator>
              <CheckIcon aria-hidden="true" />
            </DropdownMenu.ItemIndicator>
          </DropdownMenu.RadioItem>
        ))}
      </DropdownMenu.RadioGroup>
    </>
  );
}
