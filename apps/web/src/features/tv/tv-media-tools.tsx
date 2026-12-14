import { Fragment, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import {
  CameraIcon,
  CropIcon,
  DividerVerticalIcon,
  MagicWandIcon,
  ScissorsIcon,
  SizeIcon,
  TimerIcon,
  TransformIcon,
  ChevronRightIcon,
  Cross2Icon,
  DrawingPinFilledIcon,
  DrawingPinIcon,
  EnterFullScreenIcon,
  ExitFullScreenIcon,
  GridIcon,
  ViewVerticalIcon,
  Pencil2Icon,
  ReaderIcon,
  PersonIcon,
  TextAlignLeftIcon,
} from '@radix-ui/react-icons';
import { Button, Collapsible, Dialog, DialogContent, IconButton, SearchField } from '@comfyshop/ui';
import type { Asset, TvNode } from '@comfyshop/api-client';
import { readDisplayPreference, rememberDisplayPreference } from '../../app/display-preferences';
import { t } from '../../app/i18n';
import { useWorkspace } from '../../app/use-workspace';
import { PickerDialogContent } from '../../components/picker-dialog';
import { useAction } from '../../components/use-action';
import { useDialogFocus } from '../../components/use-dialog-focus';
import { AssetLibraryCollection } from '../assets/asset-library-collection';
import { gridPresets } from '../media-editor/media-edit';
import { useTvEditor, type TvMediaTool } from './tv-context';
import { materialFor, nodeEditSource } from './tv-graph';
import { SelectionReferences } from './tv-reference-strip';

const categories = ['image', 'video', 'audio', 'script'] as const;
type Category = (typeof categories)[number];
const headings = {
  image: 'imageEdit.title',
  video: 'mediaEdit.video',
  audio: 'mediaEdit.audio',
  script: 'tv.scriptTools',
} as const;
const frames = {
  current: 'tv.currentFrame',
  first: 'mediaEdit.firstFrame',
  last: 'mediaEdit.lastFrame',
} as const;
const tools = [
  { kind: 'grid', media: 'image', label: 'tv.splitGrid', hint: 'tv.splitGridHint', icon: GridIcon },
  {
    kind: 'describe',
    media: 'image',
    label: 'tv.describeImage',
    hint: 'tv.describeImageHint',
    icon: TextAlignLeftIcon,
  },
  {
    kind: 'inpaint',
    media: 'image',
    label: 'inpaint.edit',
    hint: 'tv.inpaintHint',
    icon: Pencil2Icon,
  },
  {
    kind: 'orientation',
    media: 'image',
    label: 'imageEdit.orientation',
    hint: 'tv.orientationHint',
    icon: TransformIcon,
  },
  {
    kind: 'annotate',
    media: 'image',
    label: 'imageEdit.annotate',
    hint: 'tv.annotateHint',
    icon: Pencil2Icon,
  },
  { kind: 'crop', media: 'image', label: 'tv.imageCrop', hint: 'tv.imageCropHint', icon: CropIcon },
  {
    kind: 'outpaint',
    media: 'image',
    label: 'imageEdit.outpaint',
    hint: 'tv.outpaintHint',
    icon: SizeIcon,
  },
  {
    kind: 'describeVideo',
    media: 'video',
    label: 'tv.describeVideo',
    hint: 'tv.describeVideoHint',
    icon: TextAlignLeftIcon,
  },
  {
    kind: 'shots',
    media: 'video',
    label: 'tv.shots',
    hint: 'tv.shotsHint',
    icon: ViewVerticalIcon,
  },
  {
    kind: 'frame',
    media: 'video',
    label: 'tv.videoFrame',
    hint: 'tv.videoFrameHint',
    icon: CameraIcon,
  },
  {
    kind: 'trim',
    media: 'video',
    label: 'tv.videoTrim',
    hint: 'tv.videoTrimHint',
    icon: ScissorsIcon,
  },
  {
    kind: 'videoCrop',
    media: 'video',
    label: 'mediaEdit.videoCrop',
    hint: 'tv.videoCropHint',
    icon: CropIcon,
  },
  {
    kind: 'intro',
    media: 'video',
    label: 'mediaEdit.intro',
    hint: 'tv.introHint',
    icon: MagicWandIcon,
  },
  {
    kind: 'audioTrim',
    media: 'audio',
    label: 'tv.audioTrim',
    hint: 'tv.audioTrimHint',
    icon: ScissorsIcon,
  },
  {
    kind: 'split',
    media: 'audio',
    label: 'mediaEdit.split',
    hint: 'tv.audioSplitHint',
    icon: DividerVerticalIcon,
  },
  {
    kind: 'speed',
    media: 'audio',
    label: 'mediaEdit.speed',
    hint: 'tv.audioSpeedHint',
    icon: TimerIcon,
  },
  { kind: 'script', media: 'script', label: 'tv.script', hint: 'tv.scriptHint', icon: ReaderIcon },
  { kind: 'studio', media: 'script', label: 'tv.studio', hint: 'tv.studioHint', icon: PersonIcon },
] as const;
type Tool = (typeof tools)[number];

export function TvMediaTools({
  panelRef,
  selection,
  onRemove,
  onScript,
  onStudio,
  onClose,
  addAsset,
  mobile,
  trigger,
}: {
  panelRef: RefObject<HTMLDivElement | null>;
  selection: TvNode[];
  onRemove: (id: string) => void;
  onScript: () => void;
  onStudio: () => void;
  onClose: () => void;
  addAsset: (asset: Asset) => Promise<TvNode | undefined>;
  mobile: boolean;
  trigger: RefObject<HTMLButtonElement | null>;
}) {
  const editor = useTvEditor();
  const { state } = useWorkspace();
  const prefix = `tvCanvas.${editor.data.id}` as const;
  const [pinned, setPinned] = useState(
    () => readDisplayPreference(`${prefix}.pinTools`) === 'true',
  );
  const [recent, setRecent] = useState(() =>
    (readDisplayPreference(`${prefix}.recentTools`) ?? '')
      .split(',')
      .flatMap((key) => tools.filter((tool) => tool.kind === key)),
  );
  const [expanded, setExpanded] = useState(false);
  const [search, setSearch] = useState('');
  const [preset, setPreset] = useState<'grid' | 'frame'>();
  const opened = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    opened.current?.scrollIntoView({ block: 'nearest' });
  }, [preset]);
  const [pick, setPick] = useState<{ start: TvMediaTool; media: Exclude<Category, 'script'> }>();
  const { titleRef, focusProps } = useDialogFocus();
  const action = useAction();
  useLayoutEffect(() => {
    if (!mobile) titleRef.current?.focus({ preventScroll: true });
  }, [mobile, titleRef]);
  const focused = selection.length === 1 ? selection[0] : undefined;
  const material = focused && materialFor(focused, editor.data);
  const selected =
    material && 'item' in material && categories.some((kind) => kind === material.item.media.kind)
      ? material
      : undefined;
  const query = search.trim().toLocaleLowerCase();
  const matches = tools.filter(({ label, hint, media }) =>
    [t(label), t(hint), t(headings[media])].some((s) => s.toLocaleLowerCase().includes(query)),
  );
  const groups = categories
    .map((media) => ({ media, items: matches.filter((tool) => tool.media === media) }))
    .filter((group) => group.items.length)
    .sort(
      (a, b) =>
        Number(b.media === selected?.item.media.kind) -
        Number(a.media === selected?.item.media.kind),
    );

  function launch(start: TvMediaTool, node = focused, item = selected) {
    const tool = tools.find((tool) => tool.kind === start.kind);
    if (!tool || tool.media === 'script' || !editor.editable) return;
    if (!node || !item || item.item.media.kind !== tool.media) {
      setPick({ start, media: tool.media });
      return;
    }
    const source = nodeEditSource(node, item);
    if (!trigger.current || source?.kind !== tool.media) return;
    editor.editMedia({ id: node.id, source, start, trigger: trigger.current });
    remember(tool);
  }

  function remember(tool: Tool) {
    const next = [tool, ...recent.filter((item) => item.kind !== tool.kind)].slice(0, 4);
    setRecent(next);
    rememberDisplayPreference(`${prefix}.recentTools`, next.map((tool) => tool.kind).join(','));
    if (!pinned || mobile) onClose();
  }

  function choose(tool: Tool) {
    if (tool.media === 'script') {
      if (tool.kind === 'studio') onStudio();
      else onScript();
      remember(tool);
    } else if (tool.kind === 'grid' || tool.kind === 'frame') {
      setPreset(preset === tool.kind ? undefined : tool.kind);
    } else launch({ kind: tool.kind });
  }
  const unavailable = (tool: Tool) =>
    (tool.kind === 'describe' || tool.kind === 'describeVideo') && !state.canUseTvAssistant;

  const Heading = mobile ? Dialog.Title : 'h2';
  const content = (
    <>
      <header className="tv-locator-header">
        <Heading ref={titleRef} tabIndex={-1}>
          {t('tv.tools')}
        </Heading>
        {!mobile && (
          <>
            <IconButton
              label={t(expanded ? 'tv.arrangeCollapse' : 'tv.arrangeExpand')}
              aria-pressed={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? <ExitFullScreenIcon /> : <EnterFullScreenIcon />}
            </IconButton>
            <IconButton
              label={t('tv.pinTools')}
              aria-pressed={pinned}
              onClick={() => {
                rememberDisplayPreference(`${prefix}.pinTools`, !pinned ? 'true' : null);
                setPinned(!pinned);
              }}
            >
              {pinned ? <DrawingPinFilledIcon /> : <DrawingPinIcon />}
            </IconButton>
          </>
        )}
        <IconButton label={t('common.close')} onClick={onClose}>
          <Cross2Icon />
        </IconButton>
      </header>
      <SearchField
        aria-label={t('tv.toolSearch')}
        placeholder={t('tv.toolSearch')}
        clearLabel={t('app.clearSearch')}
        maxLength={120}
        value={search}
        onValueChange={setSearch}
      />
      <div className="tv-locator-scroll">
        {!query && recent.length > 0 && (
          <div className="tv-tool-recent">
            <h3 className="form-hint">{t('prompts.recent')}</h3>
            {recent.map((tool) => (
              <Button
                key={tool.kind}
                aria-label={t('prompts.recent') + ' · ' + t(tool.label)}
                size="small"
                disabled={unavailable(tool)}
                onClick={() => choose(tool)}
              >
                {t(tool.label)}
              </Button>
            ))}
          </div>
        )}
        {matches.length ? (
          groups.map(({ media, items }) => (
            <Fragment key={media}>
              <h3 className="form-hint">{t(headings[media])}</h3>
              <div className="tv-tool-cards">
                {items.map((tool) => (
                  <div key={tool.kind} ref={preset === tool.kind ? opened : undefined}>
                    <Button
                      className="tv-tool-card"
                      variant="ghost"
                      aria-label={t(tool.label)}
                      aria-expanded={
                        tool.kind === 'grid' || tool.kind === 'frame'
                          ? preset === tool.kind
                          : undefined
                      }
                      disabled={unavailable(tool)}
                      onClick={() => choose(tool)}
                    >
                      <tool.icon />
                      <span>
                        {t(tool.label)}
                        <small>{t(unavailable(tool) ? 'tv.describeUnavailable' : tool.hint)}</small>
                      </span>
                      {(tool.kind === 'grid' || tool.kind === 'frame') && <ChevronRightIcon />}
                    </Button>
                    {tool.kind === 'frame' && preset === 'frame' && (
                      <div role="group" className="tv-tool-presets" aria-label={t(tool.label)}>
                        {(['current', 'first', 'last'] as const).map((at) => (
                          <Button
                            size="small"
                            key={at}
                            onClick={() => launch({ kind: 'frame', at })}
                          >
                            {t(frames[at])}
                          </Button>
                        ))}
                      </div>
                    )}
                    {tool.kind === 'grid' && preset === 'grid' && (
                      <div role="group" className="tv-tool-presets" aria-label={t(tool.label)}>
                        {gridPresets.map((size) => (
                          <Button
                            size="small"
                            key={size}
                            onClick={() => launch({ kind: 'grid', size })}
                          >
                            {size}×{size}
                          </Button>
                        ))}
                        <Button
                          size="small"
                          onClick={() => launch({ kind: 'grid', size: 'custom' })}
                        >
                          {t('tv.gridCustom')}
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </Fragment>
          ))
        ) : (
          <p className="tv-locator-empty">{t('tv.noTools')}</p>
        )}
        {action.error && (
          <p role="alert" className="form-error">
            {action.error}
          </p>
        )}
      </div>
      <footer>
        <SelectionReferences
          selection={selection}
          onLocate={editor.locateNode}
          onRemove={onRemove}
        />
        {!selected && matches.some((tool) => tool.media !== 'script') && (
          <span className="form-hint">{t('tv.toolTarget')}</span>
        )}
      </footer>
      <Dialog.Root
        open={!!pick}
        onOpenChange={(open) => {
          if (!open) setPick(undefined);
        }}
      >
        {pick && (
          <PickerDialogContent title={t('assetLibrary.choose')} description={t('tv.toolPick')}>
            {(scrollRoot) => (
              <AssetLibraryCollection
                picking
                fixedKind={pick.media}
                scrollRoot={scrollRoot}
                onOpen={(asset) => {
                  setPick(undefined);
                  void action.run(async () => {
                    const node = await addAsset(asset);
                    if (node) launch(pick.start, node, { item: asset, output: false });
                  });
                }}
              />
            )}
          </PickerDialogContent>
        )}
      </Dialog.Root>
    </>
  );
  return mobile ? (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="tv-tools-panel" aria-describedby={undefined} {...focusProps}>
        {content}
      </DialogContent>
    </Dialog.Root>
  ) : (
    <Collapsible.Content
      ref={panelRef}
      className="tv-locator ui-floating tv-tools-panel"
      data-wide={expanded}
      role="region"
      aria-label={t('tv.tools')}
    >
      {content}
    </Collapsible.Content>
  );
}
