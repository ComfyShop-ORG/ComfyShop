import { maxTextLength, readTextMaterial } from '../../data/read-text-material';
import { PromptLibraryButton } from '../prompts/prompt-library';
import { SavePromptButton } from '../prompts/prompt-preset-form';
import { promptInsertion } from '../prompts/prompt-template';
import { editorTitle } from '../media-editor/media-edit';
import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type WheelEvent,
} from 'react';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  DashboardIcon,
  EyeOpenIcon,
  GridIcon,
  LayersIcon,
  Pencil1Icon,
  Pencil2Icon,
  ScissorsIcon,
  StretchHorizontallyIcon,
  TrashIcon,
  UploadIcon,
} from '@radix-ui/react-icons';
import { Handle, NodeResizeControl, Position } from '@xyflow/react';
import type { NodeProps, OnResizeStart } from '@xyflow/react';
import { QueryObserver, useQueryClient } from '@tanstack/react-query';
import type { QueryObserverResult } from '@tanstack/react-query';
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  Field,
  FileInput,
  IconButton,
  Input,
  Popover,
  TextArea,
  ToggleGroup,
} from '@comfyshop/ui';
import type { Media, TvNode } from '@comfyshop/api-client';
import { t } from '../../app/i18n';
import { useSession, useWorkspace } from '../../app/use-workspace';
import { isTaskActive } from '../../domain/types';
import { MediaCardContent } from '../../components/media-cards';
import { DownloadOriginal } from '../../components/download-original';
import { TvOutputPicker } from './tv-output-picker';
import { TvBatchActions } from './tv-batch-actions';
import { MediaPreview, TextPreview } from '../../components/media-preview';
import { TaskState } from '../../components/task-state';
import { useDialogFocus } from '../../components/use-dialog-focus';
import { focusTextEnd } from '../../components/focus-text-end';
import { AssetLibraryPicker } from '../assets/asset-library-picker';
import { EditorWindowActions } from '../media-editor/editor-loading';
import { ExpandedTextDialog } from '../workflows/prompt-editor';
import { TvMaterialContext, TvSequenceContext, useTvEditor } from './tv-context';
import {
  activeOutput,
  kindIcons,
  kindLabel,
  isMaterialKind,
  materialFor,
  nodeEditSource,
  materialLabel,
  materialNodeSize,
  mediaAspectRatio,
  nodeResizeBounds,
} from './tv-graph';
import type { FlowNode, NodeMaterial } from './tv-graph';
import type { TvMediaLoader, TvMediaRequest } from './use-tv-media-loader';

const resizeCorners = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;
const groupEdges = ['top', 'right', 'bottom', 'left'] as const;
const groupColors = [
  'default',
  'red',
  'orange',
  'amber',
  'green',
  'cyan',
  'blue',
  'violet',
  'rose',
  'silver',
] as const satisfies readonly (TvNode['color'] | 'default')[];

function NodeResizeCorners({
  id,
  kind,
  aspectRatio,
}: Pick<TvNode, 'id' | 'kind'> & { aspectRatio?: number }) {
  const canvas = useContext(TvMaterialContext);
  const beginResize = canvas?.beginResize;
  const start = useMemo(
    () =>
      resizeCorners.map<OnResizeStart>(
        (corner) =>
          (...args) =>
            beginResize?.(id, corner, aspectRatio, ...args),
      ),
    [beginResize, id, aspectRatio],
  );
  return resizeCorners.map((position, index) => (
    <NodeResizeControl
      key={position}
      position={position}
      className="tv-resize-corner nopan"
      {...nodeResizeBounds(kind, aspectRatio)}
      onResizeStart={start[index]}
      onResize={canvas?.trackResize}
    />
  ));
}

function NodeCaption({
  node,
  label,
  count,
  editable,
  mobile,
}: {
  node: TvNode;
  label: string;
  count?: string;
  editable: boolean;
  mobile: boolean;
}) {
  const [renaming, setRenaming] = useState(false);
  const Icon = kindIcons[node.kind];
  return (
    <div className="tv-node-caption nodrag nopan" data-renaming={renaming}>
      <Icon aria-hidden="true" />
      {renaming && editable ? (
        <NodeNameInput node={node} placeholder={label} onClose={() => setRenaming(false)} />
      ) : editable ? (
        <Button
          variant="ghost"
          size="small"
          className="tv-caption-button"
          title={label}
          aria-label={`${t('tv.renameNode')} ${label}`}
          onDoubleClick={() => setRenaming(true)}
          onClick={(event) => {
            if (mobile || event.detail === 0) setRenaming(true);
          }}
        >
          {label}
        </Button>
      ) : (
        <span className="tv-caption-label" title={label}>
          {label}
        </span>
      )}
      {count && <span className="tv-node-count">{count}</span>}
    </div>
  );
}

function NodeNameInput({
  node,
  placeholder,
  onClose,
}: {
  node: TvNode;
  placeholder: string;
  onClose: () => void;
}) {
  const editor = useTvEditor();
  const cancelled = useRef(false);
  const [value, setValue] = useState(node.name ?? '');

  return (
    <Input
      ref={focusTextEnd}
      className="tv-caption-input"
      aria-label={t(node.kind === 'group' ? 'tv.renameGroup' : 'tv.renameNode')}
      maxLength={80}
      placeholder={placeholder}
      value={value}
      onChange={(event) => setValue(event.target.value)}
      onBlur={() => {
        const name = value.trim() || null;
        if (!cancelled.current && name !== node.name) {
          editor.setNode(node.id, (current) => ({ ...current, name }));
        }
        onClose();
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || !['Enter', 'Escape'].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        cancelled.current = event.key === 'Escape';
        event.currentTarget
          .closest<HTMLElement>('.react-flow__node')
          ?.focus({ preventScroll: true });
      }}
    />
  );
}

function CanvasAudio({
  id,
  media,
  name,
  loadMedia,
}: {
  id: string;
  media: Media;
  name: string;
  loadMedia: TvMediaLoader;
}) {
  const [peaks, setPeaks] = useState<number[]>();
  const client = useQueryClient();
  const userId = useSession().data?.user?.id ?? null;
  useLayoutEffect(() => {
    if (!media.waveform) return;
    return loadMedia(id, media, ({ src, onSettled }) => {
      const query = new QueryObserver(client, {
        queryKey: ['audio-waveform', userId, src],
        queryFn: async ({ signal }) => {
          const response = await fetch(src, { signal });
          if (!response.ok) throw new Error('Waveform unavailable');
          const result: unknown = await response.json();
          if (
            !Array.isArray(result) ||
            !result.every(
              (peak): peak is number =>
                typeof peak === 'number' && Number.isInteger(peak) && peak >= 0 && peak <= 100,
            )
          )
            throw new Error('Invalid waveform');
          return result;
        },
        staleTime: Infinity,
        retry: 1,
      });
      const update = (result: QueryObserverResult<number[]>) => {
        if (result.fetchStatus !== 'idle') return;
        if (result.isSuccess) setPeaks(result.data);
        onSettled();
      };
      const unsubscribe = query.subscribe(update);
      update(query.getCurrentResult());
      return unsubscribe;
    });
  }, [client, id, loadMedia, media, userId]);
  return (
    <div className="tv-node-audio">
      <MediaPreview media={media} name={name} audioControls="inline" waveform={peaks} />
    </div>
  );
}

// React Flow 在画布上监听原生滚轮事件。按实时高度判断，异步成品加载或节点改尺寸后也有效。
function scrollNodeText(event: WheelEvent<HTMLElement>) {
  const text = event.currentTarget;
  if (!event.ctrlKey && text.scrollHeight > text.clientHeight) event.stopPropagation();
}

function CanvasNodeMedia({
  id,
  media,
  name,
  width,
  loadMedia,
  still = false,
}: {
  id: string;
  media: Media;
  name: string;
  width: number;
  loadMedia: TvMediaLoader;
  still?: boolean;
}) {
  const [request, setRequest] = useState<TvMediaRequest>();
  useLayoutEffect(() => loadMedia(id, media, setRequest), [id, media, loadMedia]);

  if (media.kind === 'text')
    return (
      <div className="tv-generated-text tv-node-text" onWheelCapture={scrollNodeText}>
        {request && <TextPreview src={request.src} name={name} onSettled={request.onSettled} />}
      </div>
    );
  return (
    <MediaCardContent
      media={media}
      width={width}
      thumbnailRequest={request ?? null}
      hoverVideoSource={still ? 'none' : 'original'}
    />
  );
}

export function MaterialNode({ data, selected, isConnectable, width }: NodeProps<FlowNode>) {
  return (
    <MaterialCard
      node={data.node}
      selected={selected}
      isConnectable={isConnectable}
      width={width}
      sequenceAspectRatio={data.sequenceAspectRatio}
    />
  );
}

function SequenceNodeMedia({
  id,
  width,
  loadMedia,
}: {
  id: string;
  width?: number;
  loadMedia: TvMediaLoader;
}) {
  const canvas = useContext(TvSequenceContext);
  const mountSequencePreview = canvas?.mountSequencePreview;
  const mount = useCallback(
    (element: HTMLDivElement | null) => mountSequencePreview?.(id, element),
    [id, mountSequencePreview],
  );
  const first = canvas?.sequenceClips.get(id)?.[0];
  const Icon = kindIcons.sequence;

  return (
    <>
      {first ? (
        <CanvasNodeMedia
          key={first.media.thumbnail?.src ?? first.media.src}
          id={id}
          media={first.media}
          name={first.label}
          width={width ?? materialNodeSize.width}
          loadMedia={loadMedia}
          still
        />
      ) : (
        <div className="tv-material-empty">
          <Icon />
          <span>{t('tv.sequence.connectMedia')}</span>
        </div>
      )}
      {canvas?.activeSequenceId === id && <div className="tv-sequence-node-preview" ref={mount} />}
    </>
  );
}

// React Flow 移动节点外层，素材卡片按内容和控件状态更新。
const MaterialCard = memo(function MaterialCard({
  node,
  selected,
  isConnectable,
  width,
  sequenceAspectRatio,
}: Pick<NodeProps<FlowNode>, 'selected' | 'isConnectable' | 'width'> & {
  node: TvNode;
  sequenceAspectRatio?: number;
}) {
  const [draft, setDraft] = useState<{ text: string; source?: string }>();
  const [hovered, setHovered] = useState(false);
  const materialState = useContext(TvMaterialContext);
  if (!materialState) return null;
  const { data, errors, editable, mobile, loadMedia, previewNode } = materialState;
  const material = materialFor(node, data);
  const item = material && 'item' in material ? material.item : undefined;
  const task = data.tasks[node.id];
  const items = data.outputs[node.id] ?? [];
  const Icon = kindIcons[node.kind];
  const output = activeOutput(node, items);
  const canEditInline = node.kind === 'text' && editable && !mobile;
  const visual = item?.media.kind === 'image' || item?.media.kind === 'video';
  const sequence = node.kind === 'sequence';
  const aspectRatio = sequenceAspectRatio ?? mediaAspectRatio(item?.media);
  const visibleTask = material && task?.status === 'succeeded' ? undefined : task;
  const label = materialLabel(node, material);

  function editText() {
    if (draft) return;
    setDraft(nodeTextDraft(material));
  }

  return (
    <article
      className="tv-material"
      data-selected={selected}
      data-visual={visual}
      data-stacked={items.length > 1}
      data-pinned-result={!!node.resultArtifactId}
      aria-label={node.name ?? kindLabel(node.kind)}
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') setHovered(true);
      }}
      onPointerLeave={() => setHovered(false)}
    >
      <Handle
        className="tv-handle"
        aria-label={t('tv.inputPort')}
        type="target"
        position={Position.Left}
        isConnectable={isConnectable}
      />
      {!sequence && (
        <Handle
          className="tv-handle"
          aria-label={t('tv.outputPort')}
          type="source"
          position={Position.Right}
          isConnectable={isConnectable}
        />
      )}
      <NodeCaption
        node={node}
        label={label}
        count={
          output && items.length > 1 ? `${items.indexOf(output) + 1} / ${items.length}` : undefined
        }
        editable={editable}
        mobile={mobile}
      />
      <div
        className="tv-material-body"
        data-kind={node.kind}
        data-editing={!!draft && canEditInline}
        onDoubleClick={(event) => {
          if (
            event.target instanceof Element &&
            event.target.closest('button, input, textarea, [role="slider"]')
          )
            return;
          if (canEditInline) editText();
          else if (material) {
            const trigger = event.currentTarget.closest<HTMLElement>('.react-flow__node');
            if (trigger) previewNode({ id: node.id, trigger });
          }
        }}
      >
        {sequence ? (
          <SequenceNodeMedia id={node.id} width={width} loadMedia={loadMedia} />
        ) : material && 'text' in material ? (
          <p className="tv-node-text" onWheelCapture={scrollNodeText}>
            {material.text}
          </p>
        ) : item?.media.kind === 'audio' ? (
          <CanvasAudio
            key={item.media.src}
            id={node.id}
            media={item.media}
            name={label}
            loadMedia={loadMedia}
          />
        ) : item ? (
          <CanvasNodeMedia
            key={item.media.thumbnail?.src ?? item.media.src}
            id={node.id}
            media={item.media}
            name={item.filename}
            width={width ?? materialNodeSize.width}
            loadMedia={loadMedia}
          />
        ) : canEditInline ? (
          <p className="tv-empty-text">{t('tv.editTextInlineHint')}</p>
        ) : (
          <div className="tv-material-empty">
            <Icon />
            <span>{t('tv.emptyMaterial', kindLabel(node.kind))}</span>
          </div>
        )}
        {draft && canEditInline && (
          <InlineNodeText nodeId={node.id} {...draft} onClose={() => setDraft(undefined)} />
        )}
      </div>
      {(visibleTask || errors[node.id]) && (
        <div className="ui-floating tv-node-status nodrag nopan nowheel">
          {visibleTask && <TaskState task={visibleTask} />}
          {visibleTask?.status === 'failed' && visibleTask.error && (
            <p className="tv-task-error form-error" title={visibleTask.error}>
              {visibleTask.error}
            </p>
          )}
          {errors[node.id] && (
            <div role="alert" className="form-error">
              {errors[node.id]}
            </div>
          )}
        </div>
      )}
      {editable && (hovered || selected) && !draft && (
        <NodeResizeCorners id={node.id} kind={node.kind} aspectRatio={aspectRatio} />
      )}
    </article>
  );
});

function nodeTextDraft(material?: NodeMaterial) {
  return material && 'item' in material
    ? { text: '', source: material.item.media.src }
    : { text: material?.text ?? '' };
}

function useNodeText(nodeId: string, { text, source }: { text: string; source?: string }) {
  const editor = useTvEditor();
  const original = useRef(text);
  const [value, setValue] = useState(text);
  const [loading, setLoading] = useState(!!source);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!source) return;
    const controller = new AbortController();
    void readTextMaterial(source, controller.signal)
      .then((loaded) => {
        if (controller.signal.aborted) return;
        original.current = loaded;
        setValue(loaded);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setError(error instanceof Error ? error.message : t('mediaPreview.textUnavailable'));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [source]);

  function apply() {
    if (!loading && !error && value !== original.current) {
      editor.setNode(nodeId, (node) => ({ ...node, text: value, activeOutput: 'input' }));
    }
  }

  return { value, setValue, loading, error, apply };
}

function InlineNodeText({
  nodeId,
  text,
  source,
  onClose,
}: {
  nodeId: string;
  text: string;
  source?: string;
  onClose: () => void;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const discarded = useRef(false);
  const { value, setValue, loading, error, apply } = useNodeText(nodeId, { text, source });

  useLayoutEffect(() => input.current?.focus({ preventScroll: true }), []);

  return (
    <TextArea
      ref={input}
      className="tv-inline-text nodrag nopan nowheel"
      aria-label={t('tv.addText')}
      aria-invalid={!!error}
      placeholder={loading ? t('common.loading') : error || t('tv.addText')}
      readOnly={loading || !!error}
      maxLength={maxTextLength}
      value={value}
      onChange={(event) => setValue(event.target.value)}
      onBlur={() => {
        if (!discarded.current) apply();
        onClose();
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' && !(event.key === 'Enter' && (event.metaKey || event.ctrlKey)))
          return;
        if (event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        discarded.current = event.key === 'Escape';
        event.currentTarget.blur();
      }}
    />
  );
}

export function GroupNode({
  data: { node, memberCount = 0 },
  selected,
  draggable,
}: NodeProps<FlowNode>) {
  const [renaming, setRenaming] = useState(false);
  const label = node.name ?? kindLabel('group');
  const Icon = kindIcons.group;
  const count = (
    <span className="tv-node-count" aria-label={t('tv.groupCount', memberCount)}>
      {memberCount}
    </span>
  );
  return (
    <div className="tv-group" data-selected={selected} data-group-color={node.color ?? undefined}>
      {groupEdges.map((side) => (
        <div
          className="tv-group-edge tv-group-drag"
          data-side={side}
          key={side}
          aria-hidden="true"
        />
      ))}
      <div className="tv-group-title tv-group-drag">
        {renaming && draggable ? (
          <div className="tv-group-rename nodrag nopan">
            <Icon aria-hidden="true" />
            <NodeNameInput node={node} placeholder={label} onClose={() => setRenaming(false)} />
            {count}
          </div>
        ) : (
          <Button
            variant="ghost"
            size="small"
            className="tv-group-label"
            title={label}
            onDoubleClick={() => {
              if (draggable) setRenaming(true);
            }}
            onClick={(event) => {
              if (draggable && event.detail === 0) setRenaming(true);
            }}
          >
            <Icon aria-hidden="true" />
            <span>{label}</span>
            {count}
          </Button>
        )}
      </div>
      {draggable && selected && <NodeResizeCorners id={node.id} kind="group" />}
    </div>
  );
}

export function NodeTextEditor({
  node,
  material,
  mobile,
  close,
  restoreFocus,
}: {
  node: TvNode;
  material?: NodeMaterial;
  mobile: boolean;
  close: () => void;
  restoreFocus: () => void;
}) {
  const id = useId();
  const [fullscreen, setFullscreen] = useState(mobile);
  const input = useRef<HTMLTextAreaElement>(null);
  const [draft] = useState(() => nodeTextDraft(material));
  const { value, setValue, loading, error, apply } = useNodeText(node.id, draft);
  const label = material ? t('tv.editText') : t('tv.addText');
  const name = node.name ?? (material && 'item' in material ? material.item.filename : undefined);
  const disabled = loading || !!error;

  function submit() {
    if (disabled) return;
    apply();
    close();
  }

  return (
    <ExpandedTextDialog
      id={id}
      title={name ? label + ' · ' + name : label}
      fullscreen={fullscreen}
      disabled={disabled}
      onApply={submit}
      restoreFocus={restoreFocus}
      actions={
        <div className="workflow-window-actions">
          <PromptLibraryButton
            disabled={disabled}
            restoreFocus={() => input.current?.focus({ preventScroll: true })}
            onApply={(content, mode) => {
              const field = input.current;
              if (!field || disabled) throw new Error(t('app.theActionFailed'));
              const { start, end, text } = promptInsertion(field, content, mode);
              const next = value.slice(0, start) + text + value.slice(end);
              if (next.length > maxTextLength) throw new Error(t('tv.textTooLong'));
              setValue(next);
              requestAnimationFrame(() =>
                field.setSelectionRange(start + text.length, start + text.length),
              );
            }}
          />
          <SavePromptButton content={value} disabled={disabled} />
          <EditorWindowActions
            fullscreen={fullscreen}
            setFullscreen={setFullscreen}
            close={close}
          />
        </div>
      }
      footer={
        <span
          id={id + '-status'}
          className={error ? 'form-error' : 'form-hint'}
          role={error ? 'alert' : undefined}
        >
          {error ||
            (loading ? t('common.loading') : t('promptEditor.count', value.length, maxTextLength))}
        </span>
      }
    >
      <TextArea
        id={id}
        ref={input}
        className="tv-text-editor"
        aria-label={kindLabel('text')}
        aria-describedby={id + '-status'}
        rows={10}
        maxLength={maxTextLength}
        readOnly={disabled}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (
            event.key !== 'Enter' ||
            !(event.metaKey || event.ctrlKey) ||
            event.nativeEvent.isComposing
          )
            return;
          event.preventDefault();
          event.stopPropagation();
          submit();
        }}
      />
    </ExpandedTextDialog>
  );
}

function RenameGroupDialog({ node }: { node: TvNode }) {
  const editor = useTvEditor();
  const id = useId();
  const { titleRef, focusProps } = useDialogFocus();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const label = t('tv.renameGroup');
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (next) setValue(node.name ?? '');
        setOpen(next);
      }}
    >
      <Dialog.Trigger asChild>
        <Button size="small" aria-label={label}>
          <Pencil1Icon />
          {label}
        </Button>
      </Dialog.Trigger>
      <DialogContent size="compact" {...focusProps}>
        <div className="compact-dialog-heading">
          <Dialog.Title ref={titleRef} tabIndex={-1}>
            {label}
          </Dialog.Title>
          <DialogClose label={t('common.close')} />
        </div>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            editor.setNode(node.id, (current) => ({ ...current, name: value.trim() || null }));
            setOpen(false);
          }}
        >
          <Field label={t('tv.name')} htmlFor={id}>
            <Input
              id={id}
              maxLength={80}
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
          </Field>
          <div className="compact-dialog-footer">
            <Dialog.Close asChild>
              <Button>{t('deleteButton.cancel')}</Button>
            </Dialog.Close>
            <Button type="submit" variant="primary">
              {t('runParameterDialog.apply')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog.Root>
  );
}

function GroupColorPicker({ node }: { node: TvNode }) {
  const { setNode } = useTvEditor();
  const [open, setOpen] = useState(false);
  const label = t('tv.groupColor');
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <IconButton label={label}>
          <span
            className="tv-group-swatch"
            data-group-color={node.color ?? undefined}
            aria-hidden="true"
          />
        </IconButton>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="ui-menu ui-surface--solid tv-group-palette"
          aria-label={label}
          align="start"
          sideOffset={8}
          collisionPadding={8}
        >
          <ToggleGroup.Root
            type="single"
            value={node.color ?? 'default'}
            aria-label={label}
            className="tv-group-palette-options"
            onValueChange={(value) => {
              const choice = groupColors.find((color) => color === value);
              if (choice) {
                const color = choice === 'default' ? null : choice;
                setNode(node.id, (current) =>
                  current.color === color ? current : { ...current, color },
                );
              }
              setOpen(false);
            }}
          >
            {groupColors.map((color) => (
              <ToggleGroup.Item value={color} key={color} asChild>
                <IconButton label={t(`tv.groupColor.${color}`)}>
                  <span className="tv-group-swatch" data-group-color={color} aria-hidden="true" />
                </IconButton>
              </ToggleGroup.Item>
            ))}
          </ToggleGroup.Root>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function NodeEditActions({
  node,
  material,
  previewTrigger,
}: {
  node: TvNode;
  material?: NodeMaterial;
  previewTrigger?: HTMLElement;
}) {
  const editor = useTvEditor();
  if (!editor.editable) return null;
  const editSource = nodeEditSource(node, material);
  return (
    <>
      {node.kind === 'text' && (
        <IconButton
          label={material ? t('tv.edit') : t('tv.addText')}
          onClick={(event) =>
            editor.previewNode({
              id: node.id,
              trigger: previewTrigger ?? event.currentTarget,
              editText: true,
            })
          }
        >
          <Pencil2Icon />
        </IconButton>
      )}
      {editSource && (
        <IconButton
          responsiveLabel={!!previewTrigger && editSource.kind !== 'text'}
          label={editorTitle(editSource.kind)}
          onClick={(event) =>
            editor.editMedia({ id: node.id, source: editSource, trigger: event.currentTarget })
          }
        >
          {editSource.kind === 'text' ? <ScissorsIcon /> : <Pencil2Icon />}
        </IconButton>
      )}
    </>
  );
}

export function NodeActions({ node, members = [] }: { node: TvNode; members?: TvNode[] }) {
  const editor = useTvEditor();
  const { canCancelTask } = useWorkspace();
  const material = materialFor(node, editor.data);
  const task = editor.data.tasks[node.id];
  const active = isTaskActive(task?.status);
  const outputs = editor.data.outputs[node.id] ?? [];
  const current = activeOutput(node, outputs);
  const original = !!(node.assetId || node.text?.trim());
  const selections = [...outputs.map(({ id }) => id), ...(original ? ['input'] : [])];
  const index = selections.indexOf(current?.id ?? 'input');
  const [uploading, setUploading] = useState(false);

  function chooseOutput(activeOutput: string) {
    editor.setNode(node.id, (current) => ({ ...current, activeOutput }));
  }

  function cycle(step: number) {
    chooseOutput(selections[(index + step + selections.length) % selections.length]);
  }

  if (node.kind === 'group')
    return editor.editable ? (
      <section
        className="tv-node-actions tv-group-actions ui-floating nodrag nopan"
        aria-label={t('tv.nodeActions')}
      >
        <GroupColorPicker node={node} />
        <RenameGroupDialog node={node} />
        <TvBatchActions nodes={members} />
        <Button
          size="small"
          disabled={!editor.graph.nodes.some((member) => member.parentId === node.id)}
          onClick={() => editor.fitGroup(node.id)}
        >
          <StretchHorizontallyIcon />
          {t('tv.fitGroup')}
        </Button>
        <Button
          size="small"
          aria-label={t('tv.ungroupSelection')}
          onClick={() => editor.ungroupNodes([node.id])}
        >
          <LayersIcon />
          {t('tv.ungroup')}
        </Button>
      </section>
    ) : null;

  if (!editor.editable && !material) return null;

  return (
    <section
      className="tv-node-actions ui-floating nodrag nopan nowheel"
      aria-label={t('tv.nodeActions')}
    >
      <div className="tv-action-row">
        {material && (
          <IconButton
            label={t('tv.preview')}
            onClick={(event) => editor.previewNode({ id: node.id, trigger: event.currentTarget })}
          >
            <EyeOpenIcon />
          </IconButton>
        )}
        <NodeEditActions node={node} material={material} />
        {editor.editable && isMaterialKind(node.kind) && (
          <>
            <FileInput
              className="ui-toolbar-action"
              variant="inline"
              accept={node.kind === 'text' ? 'text/*,.txt,.md,.csv,.json' : `${node.kind}/*`}
              disabled={uploading}
              aria-label={material ? t('tv.replace') : t('assetLibrary.upload')}
              onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                event.target.value = '';
                if (!files.length) return;
                setUploading(true);
                void editor.receiveFiles(files, node).finally(() => setUploading(false));
              }}
            >
              <UploadIcon />
              <span className="ui-toolbar-label">
                {material ? t('tv.replace') : t('assetLibrary.upload')}
              </span>
            </FileInput>
            <AssetLibraryPicker
              responsiveLabel
              kind={node.kind}
              disabled={uploading}
              onSelect={(asset) => {
                editor.setError(node.id, '');
                if (node.kind === 'text') {
                  setUploading(true);
                  void readTextMaterial(asset.media.src)
                    .then((text) =>
                      editor.setNode(node.id, (current) => ({
                        ...current,
                        text,
                        assetId: null,
                        activeOutput: 'input',
                      })),
                    )
                    .catch((cause: unknown) =>
                      editor.setError(
                        node.id,
                        cause instanceof Error ? cause.message : t('mediaPreview.textUnavailable'),
                      ),
                    )
                    .finally(() => setUploading(false));
                } else {
                  editor.rememberAsset(asset);
                  editor.setNode(node.id, (current) => ({
                    ...current,
                    assetId: asset.id,
                    activeOutput: 'input',
                  }));
                }
              }}
            />
          </>
        )}
        {editor.editable && (
          <>
            <IconButton label={t('tv.copy')} onClick={() => void editor.copyNode(node)}>
              <CopyIcon />
            </IconButton>
            <IconButton
              label={t('tv.deleteNode')}
              disabled={active && !canCancelTask(task)}
              onClick={() => editor.deleteNodes([node.id])}
            >
              <TrashIcon />
            </IconButton>
          </>
        )}
      </div>
      {editor.editable &&
        material &&
        'item' in material &&
        (material.item.media.kind === 'image' ||
          material.item.media.kind === 'audio' ||
          material.item.media.kind === 'video') && (
          <IconButton
            label={t(
              material.item.media.kind === 'image'
                ? 'tv.imageTools'
                : material.item.media.kind === 'video'
                  ? 'workflowCategories.videoTools'
                  : 'tv.audioTools',
            )}
            onClick={() => editor.promptPanel.setPanel('tools')}
          >
            <DashboardIcon />
          </IconButton>
        )}
      {(current || outputs.length > 1 || (editor.editable && selections.length > 1)) && (
        <div className="tv-action-row tv-output-switcher">
          {editor.editable && selections.length > 1 && (
            <IconButton label={t('tv.previousOutput')} onClick={() => cycle(-1)}>
              <ChevronLeftIcon />
            </IconButton>
          )}
          {outputs.length > 1 ? (
            <TvOutputPicker
              key={node.id}
              outputs={outputs}
              current={current}
              counter={
                editor.editable ? `${index + 1} / ${selections.length}` : String(outputs.length)
              }
              onChoose={editor.editable ? chooseOutput : undefined}
            />
          ) : (
            editor.editable &&
            selections.length > 1 && (
              <span aria-live="polite">
                {index + 1} / {selections.length}
              </span>
            )
          )}
          {editor.editable && selections.length > 1 && (
            <IconButton label={t('tv.nextOutput')} onClick={() => cycle(1)}>
              <ChevronRightIcon />
            </IconButton>
          )}
          {current && <DownloadOriginal compact media={current.media} />}
          {editor.editable && current?.expandable && (
            <IconButton
              label={t('tv.expandResults')}
              onClick={() => void editor.expandResults(node.id, current)}
            >
              <GridIcon />
            </IconButton>
          )}
        </div>
      )}
    </section>
  );
}
