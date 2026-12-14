import { useRef, useState, type ReactNode } from 'react';
import {
  Button,
  DialogClose,
  Dialog,
  DialogContent,
  IconButton,
  Popover,
  SearchField,
  Switch,
  TextArea,
  TrackSlider,
} from '@comfyshop/ui';
import {
  ChevronRightIcon,
  ChevronLeftIcon,
  FaceIcon,
  ImageIcon,
  MinusIcon,
  Pencil2Icon,
  PlusIcon,
  VideoIcon,
  PersonIcon,
  StarIcon,
  ClockIcon,
} from '@radix-ui/react-icons';
import { t } from '../../../app/i18n';
import { useAction } from '../../../components/use-action';
import { focusOverlayOnOpen, useDialogFocus } from '../../../components/use-dialog-focus';
import { fieldMotion, ListPresence, m } from '../../../motion';
import type { AssistantComposer } from '../assistant/panel';
import {
  auto,
  choiceLabel,
  custom,
  defaults,
  fields,
  genre,
  other,
  presets,
  scriptRequest,
  structures,
  structureLabel,
  styles,
  styleLabel,
  type Settings,
} from './script-settings';
import { Art, ImageInput } from './script-image';
import '../../../styles/tv-script.css';

type Change = (patch: Partial<Settings>) => void;
type Controls = { value: Settings; change: Change };

function GenreWheel({ side, value, change }: Controls & { side: 'primary' | 'fusion' }) {
  const selected = value[side]!;
  const index = genre.indexOf(selected);
  const opposite = value[side === 'primary' ? 'fusion' : 'primary'];
  const position = useRef<number | null>(null);
  const last = useRef(0);
  const wheel = useRef<HTMLDivElement>(null);
  function shift(delta: number) {
    const target = (index + delta + genre.length) % genre.length;
    const next =
      genre[target] === opposite ? (target + delta + genre.length) % genre.length : target;
    change({ [side]: genre[next] });
    if (wheel.current?.contains(document.activeElement))
      wheel.current
        .querySelector<HTMLButtonElement>(`[data-genre="${next}"]`)
        ?.focus({ preventScroll: true });
  }
  return (
    <div
      className="tv-script-wheel"
      data-side={side}
      role="group"
      ref={wheel}
      aria-label={t(side === 'primary' ? 'tv.scriptGenre' : 'tv.scriptFuse')}
      onWheel={(e) => {
        e.stopPropagation();
        if (Math.abs(e.deltaY) < 2 || e.timeStamp - last.current < 130) return;
        last.current = e.timeStamp;
        shift(Math.sign(e.deltaY));
      }}
      onKeyDown={(e) => {
        if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
          e.preventDefault();
          shift(e.key === 'ArrowUp' ? -1 : 1);
        }
      }}
      onTouchStart={(e) => {
        position.current = e.touches[0].clientY;
      }}
      onTouchMove={(e) => {
        const y = e.touches[0].clientY;
        if (position.current !== null && Math.abs(y - position.current) > 32) {
          shift(Math.sign(position.current - y));
          position.current = y;
        }
      }}
      onTouchEnd={() => {
        position.current = null;
      }}
    >
      <ListPresence>
        {[-2, -1, 0, 1, 2].map((distance) => {
          const i = (index + distance + genre.length) % genre.length;
          const name = genre[i];
          return (
            <m.div key={name} {...fieldMotion} layoutDependency={selected}>
              <Button
                size="small"
                variant="ghost"
                aria-pressed={name === selected}
                disabled={name === opposite}
                tabIndex={distance === 0 ? 0 : -1}
                data-genre={i}
                data-distance={Math.abs(distance)}
                onClick={() => change({ [side]: name })}
              >
                {name === other ? <Pencil2Icon /> : <Art cell={i} />}
                <span title={name}>{name}</span>
                {!distance && (side === 'primary' ? <ChevronLeftIcon /> : <ChevronRightIcon />)}
              </Button>
            </m.div>
          );
        })}
      </ListPresence>
    </div>
  );
}
function Subject({ side, value, change }: Controls & { side: 'primary' | 'fusion' }) {
  const name = value[side]!;
  const key = side === 'primary' ? 'primaryText' : 'fusionText';
  return name === other ? (
    <TextArea
      maxLength={20}
      rows={2}
      autoFocus
      aria-label={t(side === 'primary' ? 'tv.scriptGenre' : 'tv.scriptFuse')}
      placeholder={t('tv.scriptOther')}
      value={value[key]}
      onChange={(e) => change({ [key]: e.target.value })}
    />
  ) : (
    <m.div className="tv-script-picture" layout="position" layoutDependency={!!value.fusion}>
      <Art key={name} cell={genre.indexOf(name)} />
    </m.div>
  );
}
function Themes({ value, change }: Controls) {
  const props = { value, change };
  return (
    <div className="tv-script-themes" data-blended={!!value.fusion}>
      <GenreWheel {...props} side="primary" />
      <div className="tv-script-orbs">
        <Subject {...props} side="primary" />
        {value.fusion ? (
          <>
            <Subject {...props} side="fusion" />
            <IconButton
              label={t('tv.scriptRemove')}
              size="small"
              onClick={() => change({ fusion: undefined, fusionText: '' })}
            >
              <MinusIcon />
            </IconButton>
          </>
        ) : (
          <Button
            className="tv-script-fuse"
            onClick={() => change({ fusion: genre.find((n) => n !== value.primary) })}
          >
            <PlusIcon />
            {t('tv.scriptFuse')}
          </Button>
        )}
      </div>
      {value.fusion && <GenreWheel {...props} side="fusion" />}
    </div>
  );
}

function Options({
  title,
  hint,
  summary,
  icon,
  children,
}: {
  title: string;
  hint?: string;
  summary: string;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button variant="ghost" className="tv-script-option" data-auto={summary === auto}>
          {icon}
          <span>
            <small>{title}</small>
            <span title={summary}>{summary}</span>
          </span>
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="ui-menu tv-script-options"
          aria-label={title}
          side="top"
          sideOffset={10}
          collisionPadding={10}
          onOpenAutoFocus={focusOverlayOnOpen}
        >
          {hint && (
            <header>
              {title}
              <small>{hint}</small>
            </header>
          )}
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
function StyleOptions({ value, change }: Controls) {
  const [query, setQuery] = useState('');
  const list = styles.filter(
    (name) =>
      name === custom || name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  return (
    <>
      <SearchField
        aria-label={t('tv.scriptSearch')}
        placeholder={t('tv.scriptSearch')}
        clearLabel={t('app.clearSearch')}
        value={query}
        onValueChange={setQuery}
      />
      <div className="tv-script-style-list" key={query}>
        {list.map((name) => (
          <Button
            key={name}
            variant="ghost"
            aria-pressed={value.style === name}
            onClick={() => change({ style: value.style === name ? undefined : name })}
          >
            <span className="tv-script-style-preview">
              {name === custom ? <Pencil2Icon /> : <Art cell={13 + styles.indexOf(name)} />}
            </span>
            <span title={name}>{name}</span>
          </Button>
        ))}
        {list.length === 1 && <p className="form-hint">{t('tv.scriptEmpty')}</p>}
      </div>
      {value.style === custom && (
        <div className="tv-script-reference">
          <ImageInput
            label={t('tv.scriptUpload')}
            image={value.reference}
            set={(reference) => change({ reference })}
          />
          <TextArea
            aria-label={t('tv.scriptNote')}
            rows={2}
            maxLength={8000}
            placeholder={t('tv.scriptNote')}
            value={value.styleText}
            onChange={(e) => change({ styleText: e.target.value })}
          />
        </div>
      )}
    </>
  );
}

function Parameters({ value, change }: Controls) {
  const icons = [PersonIcon, FaceIcon, ClockIcon, StarIcon];
  return (
    <div className="tv-script-params">
      {fields.map(({ key, title, limit, values }, i) => {
        const Icon = icons[i],
          selected = value[key];
        return (
          <Options
            title={title}
            summary={choiceLabel(selected)}
            hint={t('tv.scriptLimit', limit)}
            key={key}
            icon={<Icon />}
          >
            <div className="tv-script-choice-grid">
              {values.map((item) => {
                const checked = selected.includes(item);
                return (
                  <Button
                    size="small"
                    variant="ghost"
                    key={item}
                    aria-pressed={checked}
                    disabled={!checked && selected.length >= limit}
                    onClick={() =>
                      change({
                        [key]: checked ? selected.filter((n) => n !== item) : [...selected, item],
                      })
                    }
                  >
                    {item}
                  </Button>
                );
              })}
            </div>
          </Options>
        );
      })}
      <Options
        title={t('tv.scriptStyle')}
        hint={t('tv.scriptSingle')}
        icon={<ImageIcon />}
        summary={styleLabel(value)}
      >
        <StyleOptions value={value} change={change} />
      </Options>
      <Options title={t('tv.scriptStructure')} icon={<VideoIcon />} summary={structureLabel(value)}>
        <header>{t('tv.scriptEpisodes')}</header>
        <div className="tv-script-episodes">
          <TrackSlider
            label={t('tv.scriptEpisodes')}
            value={value.episodes}
            min={1}
            max={100}
            step={1}
            onValueChange={(episodes) => change({ episodes })}
          />
          <output>{t('tv.scriptCount', value.episodes)}</output>
        </div>
        <header>{t('tv.scriptStructure')}</header>
        <div className="tv-script-structures">
          {structures.map((item) => (
            <Button
              size="small"
              variant="ghost"
              key={item}
              aria-pressed={value.structure === item}
              onClick={() => change({ structure: value.structure === item ? undefined : item })}
            >
              {item}
            </Button>
          ))}
        </div>
      </Options>
    </div>
  );
}

export default function ScriptSetup({
  assistant,
  close,
  restoreFocus,
}: {
  assistant: AssistantComposer;
  close: (sent: boolean) => void;
  restoreFocus: (sent: boolean) => void;
}) {
  const [show, setShow] = useState(true);
  const [value, setValue] = useState(defaults);
  const [requirements, setRequirements] = useState('');
  const [preset, setPreset] = useState<(typeof presets)[number]>();
  const action = useAction();
  const sent = useRef(false);
  const { titleRef, focusProps } = useDialogFocus(() => restoreFocus(sent.current));
  function confirm() {
    const { send } = assistant;
    if (!send) return;
    void action.run(() =>
      send({
        skill: 'screenwriting',
        ...scriptRequest(value, requirements),
        onSent() {
          sent.current = true;
          close(true);
        },
      }),
    );
  }
  const error = action.error || (!action.busy && assistant.error);
  function change(patch: Partial<Settings>) {
    setValue((current) => ({ ...current, ...patch }));
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !action.busy) close(false);
      }}
    >
      <DialogContent
        className="tv-script"
        data-presets={show}
        aria-describedby={undefined}
        {...focusProps}
      >
        {show && (
          <aside aria-label={t('tv.scriptTop')} className="ui-floating tv-script-presets">
            <h3>{t('tv.scriptTop')}</h3>
            <div>
              {presets.map((entry, i) => (
                <Button
                  key={entry.name}
                  variant="ghost"
                  aria-pressed={preset === entry}
                  onClick={() => {
                    setPreset(entry);
                    setValue(entry.settings);
                  }}
                >
                  {i < 3 && <Art cell={genre.indexOf(entry.settings.primary)} />}
                  <span
                    className={i < 3 ? 'tv-script-rank media-glass ui-glass' : 'tv-script-rank'}
                  >
                    {i + 1}
                  </span>
                  <span>{entry.name}</span>
                </Button>
              ))}
            </div>
          </aside>
        )}
        <m.section
          className="ui-floating tv-script-panel"
          aria-label={t('tv.script')}
          layout="position"
          layoutDependency={show}
        >
          <header className="compact-dialog-heading">
            <Dialog.Title tabIndex={-1} ref={titleRef}>
              {t('tv.script')}
            </Dialog.Title>
            <DialogClose disabled={action.busy} label={t('common.close')} />
          </header>
          <m.div className="tv-script-scroll" layoutScroll>
            <Themes value={value} change={change} />
            <Parameters value={value} change={change} />
            <TextArea
              aria-label={t('tv.scriptRequirements')}
              placeholder={t('tv.scriptRequirementsHint')}
              rows={2}
              maxLength={4000}
              value={requirements}
              onChange={(event) => setRequirements(event.target.value)}
            />
          </m.div>
          <footer className="compact-dialog-footer">
            <label>
              <Switch checked={show} onCheckedChange={setShow} />
              {t('tv.scriptShow')}
            </label>
            <span className={error ? 'form-error' : 'form-hint'} role="status">
              {error ||
                t(
                  value.style === custom && value.reference
                    ? 'tv.scriptImageNotice'
                    : 'tv.scriptNotice',
                )}
            </span>
            <Dialog.Close asChild>
              <Button disabled={action.busy}>{t('deleteButton.cancel')}</Button>
            </Dialog.Close>
            <Button variant="primary" disabled={action.busy || !assistant.send} onClick={confirm}>
              {t('tv.scriptConfirm')}
            </Button>
          </footer>
        </m.section>
      </DialogContent>
    </Dialog.Root>
  );
}
