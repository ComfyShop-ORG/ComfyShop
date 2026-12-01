import { memo, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  EyeOpenIcon,
  LayersIcon,
  Pencil1Icon,
  StretchHorizontallyIcon,
  TrashIcon,
  UploadIcon,
} from '@radix-ui/react-icons';
import { Handle, NodeResizeControl, Position } from '@xyflow/react';
import type { NodeProps } from '@xyflow/react';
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
import { MediaPreview, TextPreview } from '../../components/media-preview';
import { TaskState } from '../../components/task-state';
import { useDialogFocus } from '../../components/use-dialog-focus';
import { AssetLibraryPicker } from '../assets/asset-library-picker';
import { TvMaterialContext, useTvEditor } from './tv-context';
import {
  activeOutput,
  kindIcons,
  kindLabel,
  materialFor,
  materialLabel,
  materialNodeSize,
  maxMaterialDimension,
  minNodeDimension,
  readTextMaterial,
  tvCoordinateLimit,
} from './tv-graph';
import type { FlowNode } from './tv-graph';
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

function NodeResizeCorners({ kind }: { kind: TvNode['kind'] }) {
  const maxDimension = kind === 'group' ? tvCoordinateLimit : maxMaterialDimension;
  return resizeCorners.map((position) => (
    <NodeResizeControl
      key={position}
      position={position}
      className="tv-resize-corner nopan"
      minWidth={kind === 'audio' ? materialNodeSize.width : minNodeDimension}
      minHeight={minNodeDimension}
      maxWidth={maxDimension}
      maxHeight={maxDimension}
      keepAspectRatio={kind === 'image' || kind === 'video'}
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
  return (
    <div className="tv-node-caption nodrag nopan" data-renaming={renaming}>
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
  const input = useRef<HTMLInputElement>(null);
  const cancelled = useRef(false);
  const [value, setValue] = useState(node.name ?? '');

  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, []);

  return (
    <Input
      ref={input}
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

function CanvasNodeMedia({
  id,
  media,
  name,
  width,
  loadMedia,
}: {
  id: string;
  media: Media;
  name: string;
  width: number;
  loadMedia: TvMediaLoader;
}) {
  const [request, setRequest] = useState<TvMediaRequest>();
  useLayoutEffect(() => loadMedia(id, media, setRequest), [id, media, loadMedia]);

  if (media.kind === 'text')
    return (
      <div className="tv-generated-text">
        {request && <TextPreview src={request.src} name={name} onSettled={request.onSettled} />}
      </div>
    );
  return <MediaCardContent media={media} width={width} thumbnailRequest={request ?? null} />;
}

export function MaterialNode({ data, selected, isConnectable, width }: NodeProps<FlowNode>) {
  return (
    <MaterialCard
      node={data.node}
      selected={selected}
      isConnectable={isConnectable}
      width={width}
    />
  );
}

// React Flow 移动节点外层，素材卡片按内容和控件状态更新。
const MaterialCard = memo(function MaterialCard({
  node,
  selected,
  isConnectable,
  width,
}: Pick<NodeProps<FlowNode>, 'selected' | 'isConnectable' | 'width'> & { node: TvNode }) {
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
  const visibleTask = material && task?.status === 'succeeded' ? undefined : task;
  const label = materialLabel(node, material);

  function editText() {
    if (draft) return;
    setDraft(
      material && 'item' in material
        ? { text: '', source: material.item.media.src }
        : { text: material?.text ?? '' },
    );
  }

  return (
    <article
      className="tv-material"
      data-selected={selected}
      data-visual={visual}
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
      <Handle
        className="tv-handle"
        aria-label={t('tv.outputPort')}
        type="source"
        position={Position.Right}
        isConnectable={isConnectable}
      />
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
        {material && 'text' in material ? (
          <p>{material.text}</p>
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
        <div className="tv-node-status nodrag nopan nowheel">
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
      {editable && (hovered || selected) && !draft && <NodeResizeCorners kind={node.kind} />}
    </article>
  );
});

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
  const editor = useTvEditor();
  const input = useRef<HTMLTextAreaElement>(null);
  const original = useRef(text);
  const discarded = useRef(false);
  const [value, setValue] = useState(text);
  const [loading, setLoading] = useState(!!source);
  const [error, setError] = useState('');

  useLayoutEffect(() => input.current?.focus({ preventScroll: true }), []);

  useEffect(() => {
    if (!source) return;
    let active = true;
    void readTextMaterial(source)
      .then((loaded) => {
        if (!active) return;
        original.current = loaded;
        setValue(loaded);
      })
      .catch((error: unknown) => {
        if (active) {
          setError(error instanceof Error ? error.message : t('mediaPreview.textUnavailable'));
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [source]);

  return (
    <TextArea
      ref={input}
      className="tv-inline-text nodrag nopan nowheel"
      aria-label={t('tv.addText')}
      aria-invalid={!!error}
      placeholder={loading ? t('common.loading') : error || t('tv.addText')}
      readOnly={loading || !!error}
      maxLength={65536}
      value={value}
      onChange={(event) => setValue(event.target.value)}
      onBlur={() => {
        if (!discarded.current && !loading && !error && value !== original.current) {
          editor.setNode(nodeId, (node) => ({ ...node, text: value, activeOutput: 'input' }));
        }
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
          <div className="nodrag nopan">
            <NodeNameInput node={node} placeholder={label} onClose={() => setRenaming(false)} />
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
            <span>{label}</span>
            <span className="tv-node-count" aria-label={t('tv.groupCount', memberCount)}>
              {memberCount}
            </span>
          </Button>
        )}
      </div>
      {draggable && selected && <NodeResizeCorners kind="group" />}
    </div>
  );
}

function NodeContentDialog({ node }: { node: TvNode }) {
  const editor = useTvEditor();
  const material = materialFor(node, editor.data);
  const id = useId();
  const { titleRef, focusProps } = useDialogFocus();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const creating = node.kind === 'text' && !material;
  const label =
    node.kind === 'group' ? t('tv.renameGroup') : creating ? t('tv.addText') : t('tv.edit');
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setError('');
          setValue(
            node.kind === 'group'
              ? (node.name ?? '')
              : material && 'text' in material
                ? material.text
                : (node.text ?? ''),
          );
          if (node.kind === 'text' && material && 'item' in material) {
            setLoading(true);
            void readTextMaterial(material.item.media.src)
              .then(setValue)
              .catch((error: unknown) =>
                setError(
                  error instanceof Error ? error.message : t('mediaPreview.textUnavailable'),
                ),
              )
              .finally(() => setLoading(false));
          }
        }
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
            editor.setNode(node.id, (current) =>
              current.kind === 'group'
                ? { ...current, name: value.trim() || null }
                : { ...current, text: value, activeOutput: 'input' },
            );
            setOpen(false);
          }}
        >
          <Field label={node.kind === 'group' ? t('tv.name') : kindLabel('text')} htmlFor={id}>
            {node.kind === 'group' ? (
              <Input
                id={id}
                maxLength={80}
                value={value}
                onChange={(event) => setValue(event.target.value)}
              />
            ) : (
              <TextArea
                id={id}
                disabled={loading || !!error}
                maxLength={65536}
                rows={8}
                value={value}
                onChange={(event) => setValue(event.target.value)}
              />
            )}
          </Field>
          {loading && <p role="status">{t('common.loading')}</p>}
          {error && (
            <p role="alert" className="form-error">
              {error}
            </p>
          )}
          <div className="compact-dialog-footer">
            <Dialog.Close asChild>
              <Button>{t('deleteButton.cancel')}</Button>
            </Dialog.Close>
            <Button type="submit" variant="primary" disabled={loading || !!error}>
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

export function NodeActions({ node }: { node: TvNode }) {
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

  function cycle(step: number) {
    const activeOutput = selections[(index + step + selections.length) % selections.length];
    editor.setNode(node.id, (current) => ({ ...current, activeOutput }));
  }

  if (node.kind === 'group')
    return editor.editable ? (
      <section
        className="tv-node-actions tv-group-actions ui-floating nodrag nopan"
        aria-label={t('tv.nodeActions')}
      >
        <GroupColorPicker node={node} />
        <NodeContentDialog node={node} />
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
        {editor.editable && node.kind === 'text' && <NodeContentDialog node={node} />}
        {editor.editable && (
          <>
            <FileInput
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
              {material ? t('tv.replace') : t('assetLibrary.upload')}
            </FileInput>
            {node.kind !== 'text' && (
              <AssetLibraryPicker
                kind={node.kind}
                onSelect={(asset) => {
                  editor.rememberAsset(asset);
                  editor.setNode(node.id, (current) => ({
                    ...current,
                    assetId: asset.id,
                    activeOutput: 'input',
                  }));
                  editor.setError(node.id, '');
                }}
              />
            )}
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
      {editor.editable && selections.length > 1 && (
        <div className="tv-action-row tv-output-switcher">
          <IconButton label={t('tv.previousOutput')} onClick={() => cycle(-1)}>
            <ChevronLeftIcon />
          </IconButton>
          <span aria-live="polite">
            {index + 1} / {selections.length}
          </span>
          <IconButton label={t('tv.nextOutput')} onClick={() => cycle(1)}>
            <ChevronRightIcon />
          </IconButton>
        </div>
      )}
    </section>
  );
}
