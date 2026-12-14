import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode, RefCallback } from 'react';
import { Feedback, PointerActivationConstraints } from '@dnd-kit/dom';
import { DragDropProvider, PointerSensor } from '@dnd-kit/react';
import { useSortable } from '@dnd-kit/react/sortable';
import { Cross2Icon, EnterFullScreenIcon, Pencil2Icon } from '@radix-ui/react-icons';
import type { TvNode } from '@comfyshop/api-client';
import { size } from '@comfyshop/tokens';
import { Button, Dialog, DialogClose, DialogContent, IconButton, Popover } from '@comfyshop/ui';
import { t } from '../../app/i18n';
import { LocateNodeIcon } from '../../components/canvas-navigation';
import { durationLabel } from '../../components/generation-stage';
import { MediaCardContent } from '../../components/media-cards';
import { TextPreviewExcerpt } from '../../components/media-preview';
import { useDialogFocus } from '../../components/use-dialog-focus';
import { InputImageEdit, type ImageEditInput } from '../image-editor/input-image-edit';
import { useTvEditor } from './tv-context';
import { kindLabel, materialFor, mediaAspectRatio, type NodeMaterial } from './tv-graph';
import { TvMaterialThumbnail } from './tv-material-thumbnail';

type Reference = {
  id: string;
  linkId: string;
  label: string;
  source: TvNode;
  material?: NodeMaterial;
  actions?: ReactNode;
  imageEdit?: ImageEditInput;
};
type OpenReference = { key: string; trigger: HTMLButtonElement; pinned: boolean };
type Reorder = {
  canMove: (from: string, to: string) => boolean;
  move: (from: string, to: string) => void;
};

function referenceFile({ material }: Reference) {
  return material && 'item' in material ? material.item : undefined;
}

function ReferenceContent({
  entry,
  pinned,
  onLocate,
  onPreview,
  onEdit,
}: {
  entry: Reference;
  pinned: boolean;
  onLocate: () => void;
  onPreview: () => void;
  onEdit: () => void;
}) {
  const file = referenceFile(entry);
  const media = file?.media;
  const title = entry.source.name?.trim() || file?.filename || entry.label;
  const aspect = media?.thumbnail?.sizes.length ? mediaAspectRatio(media) : undefined;
  const duration = media?.durationMs;
  const text =
    entry.material && 'text' in entry.material ? (
      entry.material.text
    ) : media?.kind === 'text' ? (
      <TextPreviewExcerpt src={media.src} />
    ) : undefined;
  const expand = pinned && entry.material && (
    <IconButton
      label={t(media?.kind === 'image' ? 'tv.viewOriginal' : 'tv.preview')}
      onClick={onPreview}
    >
      <EnterFullScreenIcon />
    </IconButton>
  );
  return (
    <div
      className="tv-reference-layout"
      data-shape={aspect ? (aspect <= 1 ? 'portrait' : 'landscape') : undefined}
      style={aspect ? ({ '--tv-reference-aspect': aspect } as CSSProperties) : undefined}
    >
      <header className="tv-reference-details">
        <strong className="tv-reference-heading">{title}</strong>
        <div className="tv-reference-actions">
          <IconButton
            className="tv-reference-locate"
            label={t('tv.locateSource')}
            onClick={onLocate}
          >
            <LocateNodeIcon aria-hidden="true" />
          </IconButton>
          {!aspect && expand}
        </div>
        {(entry.label !== title || !!duration) && (
          <span className="tv-reference-meta">
            {entry.label !== title && <span>{entry.label}</span>}
            {entry.label !== title && !!duration && ' · '}
            {!!duration && <span>{durationLabel(duration)}</span>}
          </span>
        )}
        {file?.filename && file.filename !== title && file.filename !== entry.label && (
          <span className="tv-reference-filename">{file.filename}</span>
        )}
        {!entry.material && <span className="tv-reference-meta">{t('tv.noMaterial')}</span>}
      </header>
      {text && <p className="tv-reference-excerpt">{text}</p>}
      {aspect && media && (
        <div className="tv-reference-picture">
          <MediaCardContent
            media={media}
            compact
            width={Math.min(
              parseFloat(size.sidebar),
              aspect * (parseFloat(size.submenu) + parseFloat(size.touch)),
            )}
          />
        </div>
      )}
      {pinned && (aspect || entry.actions || entry.imageEdit) && (
        <div className="tv-reference-toolbar">
          {aspect && expand}
          {entry.actions}
          {entry.imageEdit && (
            <IconButton
              label={t('imageEdit.title')}
              disabled={entry.imageEdit.disabled}
              onClick={onEdit}
            >
              <Pencil2Icon />
            </IconButton>
          )}
        </div>
      )}
    </div>
  );
}

// 原位保留同一素材的淡化副本，松手时按工作流绑定更新各项位置。
const referencePlugins = [Feedback.configure({ feedback: 'clone' })];
const referenceSensors = [
  PointerSensor.configure({
    activationConstraints: [new PointerActivationConstraints.Distance({ value: 5 })],
  }),
];

function SortableReference({
  id,
  index,
  insert,
  children,
}: {
  id: string;
  index: number;
  insert?: 'before' | 'after';
  children: (ref: RefCallback<HTMLButtonElement>) => ReactNode;
}) {
  const { ref, handleRef, isDragging } = useSortable({
    id,
    index,
    plugins: referencePlugins,
    transition: { idle: true },
  });
  return (
    <li ref={ref} data-insert={insert} data-lifted={isDragging || undefined}>
      {children(handleRef)}
    </li>
  );
}

export function SelectionReferences({
  selection,
  onLocate,
  onRemove,
}: {
  selection: TvNode[];
  onLocate: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  const { data } = useTvEditor();
  if (!selection.length) return null;
  const entries = selection.map((source) => ({
    id: source.id,
    linkId: source.id,
    source,
    label: kindLabel(source.kind),
    material: materialFor(source, data),
    actions: (
      <Button size="small" onClick={() => onRemove(source.id)}>
        <Cross2Icon />
        {t('tv.assistantRemove')}
      </Button>
    ),
  }));
  return <ReferenceList entries={entries} onLocate={onLocate} />;
}

function ReferenceList({
  entries,
  onLocate,
  reorder,
}: {
  entries: Reference[];
  onLocate: (id: string) => void;
  reorder?: Reorder;
}) {
  const editor = useTvEditor();
  const [open, setOpen] = useState<OpenReference>();
  const [editing, setEditing] = useState<OpenReference>();
  const list = useRef<HTMLUListElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const skipFocus = useRef<HTMLElement | null>(null);
  const keyboardPin = useRef(false);
  const dragSource = useRef<string | null>(null);
  const hoveredSlot = useRef<string | undefined>(undefined);
  const [insertion, setInsertion] = useState<{ to: string; side: 'before' | 'after' }>();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  function focusPinned() {
    if (!keyboardPin.current || !card.current) return;
    keyboardPin.current = false;
    card.current.focus({ preventScroll: true });
  }
  useLayoutEffect(focusPinned, [open]);
  function reveal(key: string, trigger: HTMLButtonElement, pinned = false) {
    clearTimeout(timer.current);
    if (dragSource.current || editing) return;
    if (!pinned && open?.pinned && open.trigger.isConnected) return;
    setOpen({ key, trigger, pinned });
  }
  function leave() {
    clearTimeout(timer.current);
    // 指针可跨过缩略图与预览之间的间隙。
    timer.current = setTimeout(
      () => setOpen((current) => (current?.pinned ? current : undefined)),
      140,
    );
  }
  function dismiss(restore = false) {
    clearTimeout(timer.current);
    setOpen(undefined);
    if (restore && open) {
      skipFocus.current = open.trigger;
      open.trigger.focus({ preventScroll: true });
    }
  }
  function dropSlot(event?: Event) {
    const strip = list.current;
    if (!strip || !(event instanceof PointerEvent)) return;
    const { clientX: x, clientY: y } = event;
    const rect = strip.getBoundingClientRect();
    if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return;
    const gap = parseFloat(getComputedStyle(strip).columnGap);
    // 拖动层和占位副本共用一个格子，按固定宽度的可见槽位命中。
    const step = (rect.width + gap) / entries.length;
    const index = Math.floor((x - rect.left + gap / 2) / step);
    return entries[index]?.id;
  }
  const sortable = !!reorder && entries.length > 1;
  const content = (
    <ul
      ref={list}
      className="tv-reference-buttons"
      aria-label={t('tv.references')}
      data-reorder={sortable || undefined}
    >
      {entries.map((entry, index) => {
        const key = entry.linkId;
        const active = open?.key === key ? open : undefined;
        const file = referenceFile(entry);
        const name = file?.filename || entry.source.name;
        const label = name ? entry.label + ' · ' + name : entry.label;
        const render = (ref?: RefCallback<HTMLButtonElement>) => (
          <>
            <Popover.Root
              open={!!active}
              onOpenChange={(next) => {
                if (!next && active) dismiss();
              }}
            >
              <Popover.Trigger asChild>
                <Button
                  ref={ref}
                  className="tv-reference-trigger"
                  size="small"
                  variant="ghost"
                  aria-label={label}
                  onPointerEnter={(event) => {
                    if (event.pointerType === 'mouse' && !event.buttons)
                      reveal(key, event.currentTarget);
                  }}
                  onPointerLeave={leave}
                  onFocus={(event) => {
                    if (skipFocus.current === event.currentTarget) skipFocus.current = null;
                    else if (event.currentTarget.matches(':focus-visible'))
                      reveal(key, event.currentTarget);
                  }}
                  onBlur={leave}
                  onClick={(event) => {
                    event.preventDefault();
                    if (dragSource.current) return;
                    if (active?.pinned) {
                      dismiss();
                      return;
                    }
                    keyboardPin.current = event.detail === 0;
                    if (!keyboardPin.current) event.currentTarget.focus({ preventScroll: true });
                    reveal(key, event.currentTarget, true);
                  }}
                >
                  <TvMaterialThumbnail
                    kind={entry.source.kind}
                    media={file?.media}
                    width={parseFloat(size.touch)}
                    index={index}
                  />
                </Button>
              </Popover.Trigger>
              {active && (
                <Popover.Portal>
                  <Popover.Content
                    ref={card}
                    tabIndex={-1}
                    aria-label={label}
                    className="ui-menu tv-reference-card"
                    data-pinned={active.pinned || undefined}
                    side="top"
                    align="start"
                    sideOffset={4}
                    collisionPadding={8}
                    onPointerEnter={() => clearTimeout(timer.current)}
                    onPointerLeave={leave}
                    onFocus={() => clearTimeout(timer.current)}
                    onOpenAutoFocus={(event) => {
                      event.preventDefault();
                      focusPinned();
                    }}
                    onCloseAutoFocus={(event) => event.preventDefault()}
                    onEscapeKeyDown={(event) => {
                      event.preventDefault();
                      dismiss(true);
                    }}
                    onKeyDownCapture={(event) => {
                      // 图标的名称提示与素材卡同步收起，编辑弹框自行处理 Esc。
                      if (
                        event.key === 'Escape' &&
                        event.currentTarget.contains(event.target as Node)
                      ) {
                        event.preventDefault();
                        event.stopPropagation();
                        dismiss(true);
                      }
                    }}
                    onInteractOutside={(event) => {
                      if (list.current?.contains(event.target as Node)) event.preventDefault();
                    }}
                  >
                    <ReferenceContent
                      entry={entry}
                      pinned={active.pinned}
                      onLocate={() => {
                        dismiss();
                        onLocate(entry.source.id);
                      }}
                      onEdit={() => {
                        dismiss();
                        setEditing(active);
                      }}
                      onPreview={() => {
                        skipFocus.current = active.trigger;
                        dismiss();
                        editor.previewNode({ id: entry.source.id, trigger: active.trigger });
                      }}
                    />
                  </Popover.Content>
                </Popover.Portal>
              )}
            </Popover.Root>
            {entry.imageEdit && (
              <InputImageEdit
                {...entry.imageEdit}
                launcher={{
                  open: editing?.key === key,
                  onOpenChange: (next) => {
                    if (!next) setEditing(undefined);
                  },
                  restoreFocus: () => {
                    if (!editing?.trigger.isConnected) return;
                    skipFocus.current = editing.trigger;
                    editing.trigger.focus({ preventScroll: true });
                  },
                }}
              />
            )}
          </>
        );
        if (!sortable) return <li key={key}>{render()}</li>;
        return (
          <SortableReference
            key={key}
            id={key}
            index={index}
            insert={insertion?.to === entry.id ? insertion.side : undefined}
          >
            {render}
          </SortableReference>
        );
      })}
    </ul>
  );
  if (!reorder || !sortable) return content;
  return (
    <DragDropProvider
      sensors={referenceSensors}
      onBeforeDragStart={(event) => {
        const from = entries.find((entry) => entry.linkId === event.operation.source?.id)?.id;
        if (!from || !entries.some((slot) => slot.id !== from && reorder.canMove(from, slot.id))) {
          event.preventDefault();
        }
      }}
      onDragStart={({ operation }) => {
        dragSource.current =
          entries.find((entry) => entry.linkId === operation.source?.id)?.id ?? null;
        dismiss();
      }}
      onDragMove={({ nativeEvent }) => {
        const from = dragSource.current;
        if (!from || !nativeEvent) return;
        const id = dropSlot(nativeEvent);
        if (id === hoveredSlot.current) return;
        hoveredSlot.current = id;
        const position = (field: string) => entries.findIndex((slot) => slot.id === field);
        setInsertion(
          id && reorder.canMove(from, id)
            ? { to: id, side: position(id) < position(from) ? 'before' : 'after' }
            : undefined,
        );
      }}
      onDragEnd={({ nativeEvent, canceled }) => {
        const from = dragSource.current;
        const id = dropSlot(nativeEvent);
        dragSource.current = null;
        hoveredSlot.current = undefined;
        setInsertion(undefined);
        if (!canceled && from && id && from !== id) reorder.move(from, id);
      }}
    >
      {content}
    </DragDropProvider>
  );
}

export function TvReferenceStrip({ entries, reorder }: { entries: Reference[]; reorder: Reorder }) {
  const editor = useTvEditor();
  const row = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const [capacity, setCapacity] = useState(entries.length);
  const [expanded, setExpanded] = useState(false);
  const { titleRef, focusProps } = useDialogFocus();
  useLayoutEffect(() => {
    const strip = row.current;
    const button = more.current;
    if (!strip || !button) return;
    const measure = () => {
      const gap = parseFloat(getComputedStyle(strip).columnGap);
      const step = parseFloat(size.touch) + gap;
      const width = strip.clientWidth;
      setCapacity(
        entries.length * step - gap <= width
          ? entries.length
          : Math.max(0, Math.floor((width - button.offsetWidth) / step)),
      );
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(strip);
    resize.observe(button);
    return () => resize.disconnect();
  }, [entries.length]);
  const extra = Math.max(0, entries.length - capacity);
  // 按全部引用预留最多三格，避免按已显示数量换行时反复触发宽度测量。
  const slots = Math.min(3, entries.length);
  return (
    <div
      className="tv-generation-references"
      ref={row}
      style={{
        flexBasis: `min(100%, ${slots} * var(--size-touch) + ${slots - 1} * var(--space-2))`,
      }}
    >
      {capacity > 0 && (
        <ReferenceList
          entries={entries.slice(0, capacity)}
          onLocate={editor.locateNode}
          reorder={reorder}
        />
      )}
      <Dialog.Root open={expanded} onOpenChange={setExpanded}>
        <Dialog.Trigger asChild>
          <Button
            ref={more}
            className="tv-reference-more"
            data-unused={!extra || undefined}
            size="small"
            variant="ghost"
          >
            {t('tv.moreReferences', extra || 1)}
          </Button>
        </Dialog.Trigger>
        <DialogContent size="form" className="tv-reference-list-dialog" {...focusProps}>
          <div className="compact-dialog-heading">
            <Dialog.Title ref={titleRef} tabIndex={-1}>
              {t('tv.references')}
            </Dialog.Title>
            <DialogClose label={t('common.close')} size="small" />
          </div>
          <ReferenceList
            entries={entries}
            onLocate={(id) => {
              setExpanded(false);
              editor.locateNode(id);
            }}
          />
        </DialogContent>
      </Dialog.Root>
    </div>
  );
}
