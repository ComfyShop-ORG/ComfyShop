import {
  lazy,
  Suspense,
  useMemo,
  useState,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type Ref,
} from 'react';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ChevronDownIcon,
  CircleIcon,
  EraserIcon,
  Pencil1Icon,
  TrashIcon,
} from '@radix-ui/react-icons';
import { useQuery } from '@tanstack/react-query';
import {
  Button,
  DropdownMenu,
  FieldHelp,
  IconButton,
  Popover,
  RangeSlider,
  ToggleGroup,
} from '@comfyshop/ui';
import type { ImageInput } from './image-input';
import { createRequestId } from '../../data/request-id';
import { t } from '../../app/i18n';
import { useWorkspace } from '../../app/use-workspace';
import { assetQuery } from '../assets/asset-queries';
import { useCanvasImage } from './canvas-viewport';
import { maskFile } from './mask-bitmap';
import type { MaskChange, MaskTool } from './mask-bitmap';
import type { MaskEditor } from './mask-fields';
import { useFrameHistory } from './use-frame-history';
import { useMaskSelection } from './use-mask-selection';

const MaskCanvas = lazy(() => import('./mask-canvas'));
const portraitParts = [
  ['hair', 1],
  ['face', 3],
  ['clothes', 4],
  ['background', 0],
] as const;

export type MaskState = 'pending' | 'empty' | 'painted' | 'uploaded';
export type MaskExport = () => Promise<ImageInput | null>;
type Props = {
  image: HTMLImageElement;
  editor: Pick<MaskEditor, 'assetId' | 'sharedAsset' | 'nativeAlpha'>;
  onSave?: (file: ImageInput | null, signal: AbortSignal) => Promise<boolean>;
  close?: () => void;
  read?: Ref<MaskExport>;
  onState?: (state: MaskState) => void;
};

export function MaskSurface({ image, editor, onSave, close, read, onState }: Props) {
  const { api, state: account, workspaceScope } = useWorkspace();
  const [initial] = useState(() => ({ id: editor.assetId, shared: editor.sharedAsset }));
  const maskQuery = useQuery({
    ...assetQuery(api, account.userId, initial.id, workspaceScope),
    enabled: !!initial.id && !initial.shared,
  });
  const chosenMask = initial.shared ?? maskQuery.data;
  const oldMask = useCanvasImage(chosenMask?.media.src);
  const matchingMask =
    oldMask &&
    image.naturalWidth === oldMask.naturalWidth &&
    image.naturalHeight === oldMask.naturalHeight
      ? oldMask
      : undefined;
  const loadingMask = !!initial.id && !maskQuery.isError && oldMask === undefined;
  const sourceAlpha = editor.nativeAlpha && !initial.id;
  const original = sourceAlpha ? image : matchingMask;
  const [tool, setTool] = useState<MaskTool>('paint');
  const [brush, setBrush] = useState<number>();
  const history = useFrameHistory<MaskChange | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [covered, setCovered] = useState(false);
  const [saving, setSaving] = useState(false);
  // 返回画布时立即取消本轮导出和上传，防止迟到的结果覆盖下一轮编辑。
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => request.current?.abort(), [api, account.userId, image]);
  const [error, setError] = useState('');
  const changes = useMemo(
    () => history.items.slice(1, history.index + 1).filter((item) => item !== null),
    [history.items, history.index],
  );
  const shortEdge = Math.min(image.naturalWidth, image.naturalHeight);
  const maxBrush = Math.max(1, Math.floor(shortEdge / 2));
  const diameter = brush ?? Math.min(maxBrush, Math.max(8, Math.round(shortEdge * 0.07)));
  const disabled = saving || loadingMask;
  const brushLabel = t('mask.brushSize');
  const canClear = changes.at(-1) !== 'clear' && (!!original || changes.length > 0);
  const selection = useMaskSelection(image, commit);

  function commit(change: MaskChange) {
    setError('');
    history.commit(change);
  }

  function navigate(direction: -1 | 1) {
    selection.cancel();
    history.navigate(direction);
  }

  const state: MaskState =
    disabled || drawing || selection.busy
      ? 'pending'
      : !covered
        ? 'empty'
        : changes.length
          ? 'painted'
          : 'uploaded';
  useEffect(() => onState?.(state), [state, onState]);

  // 重试时沿用同一份文件和请求标识，笔迹、撤销位置或遮罩来源改变后再重新导出。
  const prepared = useRef<ImageInput | null>(null);
  useLayoutEffect(() => {
    prepared.current = null;
  }, [image, original, changes, sourceAlpha]);
  async function exportMask() {
    if (!editor.nativeAlpha && changes.at(-1) === 'clear') return null;
    if (prepared.current) return prepared.current;
    try {
      const file = await maskFile(image, original, changes, sourceAlpha, !!read);
      if (!file) return null;
      prepared.current = { file, id: createRequestId() };
      return prepared.current;
    } catch {
      throw new Error(t('mask.exportFailed'));
    }
  }
  useImperativeHandle(read, () => exportMask);

  async function apply() {
    if (!onSave || state === 'pending' || !changes.length) return;
    request.current = new AbortController();
    const { signal } = request.current;
    setSaving(true);
    setError('');
    try {
      const file = await exportMask();
      if (signal.aborted) return;
      const saved = await onSave(file, signal);
      if (signal.aborted) return;
      if (saved) close?.();
      else setError(t('mask.saveFailed'));
    } catch (failure) {
      if (signal.aborted) return;
      setError(failure instanceof Error ? failure.message : t('mask.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  const warning =
    oldMask && !matchingMask
      ? t('mask.sizeMismatch')
      : initial.id && (maskQuery.isError || oldMask === null)
        ? t('mask.cannotReadMask')
        : '';
  const status = error || (selection.status && t(`mask.${selection.status}`)) || warning;
  const failed =
    !!error || selection.status === 'loadFailed' || selection.status === 'inferenceFailed';

  return (
    <div
      className="image-ai-surface"
      role="region"
      aria-label={t('mask.tools')}
      onKeyDown={(event) => {
        if (drawing || disabled || !(event.ctrlKey || event.metaKey) || event.altKey) return;
        if (event.key.toLowerCase() === 'z' && !(event.target instanceof HTMLInputElement)) {
          event.preventDefault();
          navigate(event.shiftKey ? 1 : -1);
        }
      }}
    >
      <div className="canvas-editor-toolbar mask-toolbar">
        <FieldHelp label={t('common.fieldHelp', t('mask.tools'))} help={t('mask.help')} />
        <ToggleGroup.Root
          className="canvas-tool-group"
          type="single"
          aria-label={t('mask.tools')}
          value={tool}
          disabled={disabled || drawing}
          onValueChange={(value) => {
            if (value === 'paint' || value === 'erase' || value === 'add' || value === 'subtract') {
              selection.cancel();
              setTool(value);
            }
          }}
        >
          <ToggleGroup.Item value="paint" asChild>
            <IconButton label={t('mask.paint')} size="large">
              <Pencil1Icon aria-hidden="true" />
            </IconButton>
          </ToggleGroup.Item>
          <ToggleGroup.Item value="erase" asChild>
            <IconButton label={t('mask.erase')} size="large">
              <EraserIcon aria-hidden="true" />
            </IconButton>
          </ToggleGroup.Item>
          {(['add', 'subtract'] as const).map((mode) => (
            <ToggleGroup.Item key={mode} value={mode} asChild>
              <Button variant="ghost" size="large">
                {t(`mask.${mode}`)}
              </Button>
            </ToggleGroup.Item>
          ))}
        </ToggleGroup.Root>
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <Button size="large" variant="ghost" disabled={disabled || drawing || selection.busy}>
              {t('mask.portrait')} <ChevronDownIcon aria-hidden="true" />
            </Button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              className="ui-menu"
              sideOffset={4}
              aria-label={t('mask.portrait')}
            >
              {portraitParts.map(([part, category]) => (
                <DropdownMenu.Item
                  key={part}
                  className="ui-menu-item"
                  onSelect={() =>
                    selection.select(
                      { kind: 'portrait', category },
                      tool === 'subtract' ? 'subtract' : 'add',
                    )
                  }
                >
                  {t(`mask.${part}`)}
                </DropdownMenu.Item>
              ))}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
        <Popover.Root>
          <Popover.Trigger asChild>
            <Button
              className="mask-brush-trigger"
              size="large"
              variant="ghost"
              aria-label={brushLabel}
              disabled={disabled || drawing || tool === 'add' || tool === 'subtract'}
            >
              <CircleIcon aria-hidden="true" />
              {t('mask.pixels', diameter)}
            </Button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              className="ui-menu mask-brush-menu"
              aria-label={brushLabel}
              side="bottom"
              sideOffset={8}
            >
              <RangeSlider
                label={brushLabel}
                min={1}
                max={maxBrush}
                step={1}
                value={diameter}
                detail={t('mask.pixels', diameter)}
                onValueChange={setBrush}
              />
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
        <div className="canvas-tool-group">
          <IconButton
            label={t('frame.undo')}
            size="large"
            disabled={disabled || drawing || !history.canUndo}
            onClick={() => navigate(-1)}
          >
            <ArrowLeftIcon aria-hidden="true" />
          </IconButton>
          <IconButton
            label={t('frame.redo')}
            size="large"
            disabled={disabled || drawing || !history.canRedo}
            onClick={() => navigate(1)}
          >
            <ArrowRightIcon aria-hidden="true" />
          </IconButton>
          <IconButton
            label={t('mask.clear')}
            size="large"
            disabled={disabled || drawing || !canClear}
            onClick={() => {
              selection.cancel();
              commit('clear');
            }}
          >
            <TrashIcon aria-hidden="true" />
          </IconButton>
        </div>
        {onSave && (
          <Button
            variant="primary"
            disabled={state === 'pending' || !changes.length}
            onClick={() => void apply()}
          >
            {t(saving ? 'mediaEdit.saving' : 'runParameterDialog.apply')}
          </Button>
        )}
      </div>
      <div className="image-edit-stage">
        <Suspense
          fallback={
            <p className="canvas-editor-viewport" role="status">
              {t('common.loading')}
            </p>
          }
        >
          {!loadingMask ? (
            <MaskCanvas
              image={image}
              original={original}
              sourceAlpha={sourceAlpha}
              changes={changes}
              diameter={diameter}
              tool={tool}
              disabled={disabled}
              selecting={selection.busy}
              status={
                <span className="image-edit-dimensions">
                  {status ? (
                    <span
                      className={failed ? 'form-error' : undefined}
                      role={failed ? 'alert' : 'status'}
                    >
                      {status}
                    </span>
                  ) : (
                    t('mask.dimensions', image.naturalWidth, image.naturalHeight)
                  )}
                </span>
              }
              onDraw={(active) => {
                if (active) selection.cancel();
                setDrawing(active);
              }}
              onCommit={commit}
              onCoverage={onState ? setCovered : undefined}
              onSelect={(point, mode) => selection.select({ kind: 'point', point }, mode)}
            />
          ) : (
            <p className="canvas-editor-viewport" role="status">
              {t('common.loading')}
            </p>
          )}
        </Suspense>
      </div>
    </div>
  );
}
