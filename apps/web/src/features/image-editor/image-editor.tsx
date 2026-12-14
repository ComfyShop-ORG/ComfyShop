import { lazy, Suspense, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { AiEditAction, inpaintAction, outpaintAction, type AiAction } from './ai-edit-action';
import {
  Cross2Icon,
  EyeOpenIcon,
  DividerVerticalIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  DotsHorizontalIcon,
  ResetIcon,
} from '@radix-ui/react-icons';
import { Button, IconButton, Popover } from '@comfyshop/ui';
import { t } from '../../app/i18n';
import { EditorWindowActions } from '../media-editor/editor-loading';
import { useCanvasImage } from './canvas-viewport';
import { useFrameHistory } from './use-frame-history';
import EditCanvas, { type EditTool, type DrawingTool } from './edit-canvas';
import { EditTools } from './edit-controls';
import {
  boxKeys,
  canExport,
  edges,
  fullImage,
  imageSize,
  oriented,
  outputSize,
  type ImageEdits,
} from './image-edits';

import { exportImages } from './image-render';
import type { EditorSession, EditedFile, EditSaveMode } from '../media-editor/media-edit';
import { EditSaveButton } from '../media-editor/edit-save-button';

const AiEditPanel = lazy(() => import('./ai-edit-panel'));

type EditorProps = EditorSession & {
  src: string;
  filename: string;
};

function Editor({
  image,
  mediaStart,
  filename,
  saveToInput,
  sourceAction,
  canvasTarget,
  view,
  onSave,
  close,
}: Omit<EditorProps, 'src'> & { image: HTMLImageElement }) {
  const saveToCanvas = !!canvasTarget;
  const initial = fullImage(image);
  const gridSize = mediaStart?.kind === 'grid' ? mediaStart.size : undefined;
  const initialPanel =
    gridSize === 'custom'
      ? 'crop'
      : mediaStart?.kind === 'crop' ||
          mediaStart?.kind === 'annotate' ||
          mediaStart?.kind === 'orientation'
        ? mediaStart.kind
        : undefined;
  const history = useFrameHistory(
    initial,
    typeof gridSize === 'number'
      ? { ...initial, grid: { rows: gridSize, columns: gridSize } }
      : undefined,
  );
  const current = history.current;
  const [draft, setDraft] = useState<ImageEdits | null>(null);
  const [ai, setAi] = useState<AiAction | 'source' | undefined>(
    mediaStart?.kind === 'inpaint'
      ? inpaintAction
      : mediaStart?.kind === 'outpaint'
        ? outpaintAction
        : undefined,
  );
  const [initialPrompt, setInitialPrompt] = useState(
    mediaStart?.kind === 'inpaint' ? mediaStart.prompt : undefined,
  );
  const [tool, setTool] = useState<EditTool>(initialPanel ?? 'crop');
  const { fullscreen, setFullscreen } = view;
  const [original, setOriginal] = useState(false);
  const [split, setSplit] = useState<number | null>(null);
  const [linked, setLinked] = useState(true);
  const [drawing, setDrawing] = useState<DrawingTool>({
    kind: 'arrow',
    color: '#ff4030',
    weight: 2,
  });
  const [picking, setPicking] = useState(false);
  const prepared = useRef<{ edit: ImageEdits; whole: boolean; files: EditedFile[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const mounted = useRef(true);
  const dialog = useRef<HTMLDivElement>(null);
  const edit = draft ?? current;
  const [layerId, selectLayer] = useState<string>();
  const layer = edit.layers.find((item) => item.id === layerId) ?? edit.layers.at(-1);
  const base = imageSize(edit.image);
  const source = oriented(base, edit.turns);
  const size = outputSize(edit);
  const maxBorder = Math.max(
    ...Object.values(edit.padding),
    Math.min(2048, Math.max(32, Math.round(Math.min(size.innerWidth, size.innerHeight) / 4))),
  );
  const validGrid = edit.grid.columns <= size.width && edit.grid.rows <= size.height;
  const validSize = canExport(size);
  const allowed = validSize && validGrid;
  const textEntry =
    draft?.marks.at(-1)?.kind === 'text' &&
    draft.marks.at(-1)?.text === undefined &&
    tool === 'annotate';
  const tiles = edit.grid.columns * edit.grid.rows;
  const chosen = tiles - (edit.grid.excluded?.length ?? 0);
  const destinationLabel = saveToCanvas
    ? { full: t('imageEdit.saveToCanvas'), short: t('imageEdit.saveCanvasShort') }
    : tiles > 1
      ? { full: t('imageEdit.saveTiles', chosen), short: t('imageEdit.tilesShort', chosen) }
      : saveToInput
        ? { full: t('imageEdit.applyInput'), short: t('runParameterDialog.apply') }
        : { full: t('imageEdit.save'), short: t('imageEdit.saveShort') };
  const saveTitle = busy ? t('mediaEdit.saving') : destinationLabel.full;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!fullscreen || ai || busy || picking || textEntry) return;
    // 展开的工具先接收 Esc。浮层开始淡出后，下一次 Esc 直接恢复窗口。
    function restoreWindow(event: KeyboardEvent) {
      const surface = dialog.current;
      if (
        event.key !== 'Escape' ||
        !surface ||
        surface.closest('[aria-hidden="true"], [inert]') ||
        surface.querySelector('[aria-expanded="true"]')
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      setFullscreen(false);
    }
    window.addEventListener('keydown', restoreWindow, true);
    return () => window.removeEventListener('keydown', restoreWindow, true);
  }, [ai, busy, fullscreen, picking, textEntry, setFullscreen]);

  function change(next: ImageEdits, commit: boolean) {
    setOriginal(false);
    setSplit(null);
    setError('');
    if (!commit) {
      setDraft(next);
      return;
    }
    setDraft(null);
    if (
      next.image !== current.image ||
      next.layers !== current.layers ||
      next.percent !== current.percent ||
      next.turns !== current.turns ||
      next.flipX !== current.flipX ||
      next.flipY !== current.flipY ||
      next.angle !== current.angle ||
      edges.some((edge) => next.padding[edge] !== current.padding[edge]) ||
      next.grid.rows !== current.grid.rows ||
      next.grid.columns !== current.grid.columns ||
      next.grid.columnCuts !== current.grid.columnCuts ||
      next.grid.rowCuts !== current.grid.rowCuts ||
      next.grid.excluded !== current.grid.excluded ||
      next.pixels?.width !== current.pixels?.width ||
      next.pixels?.height !== current.pixels?.height ||
      next.marks !== current.marks ||
      Object.keys(next.tone).some(
        (key) =>
          next.tone[key as keyof typeof next.tone] !== current.tone[key as keyof typeof next.tone],
      ) ||
      next.fill !== current.fill ||
      next.ratio !== current.ratio ||
      boxKeys.some((k) => next.crop[k] !== current.crop[k])
    )
      history.commit(next);
  }
  function toggleComparison() {
    setOriginal(false);
    setPicking(false);
    setDraft(null);
    setSplit(split === null ? 50 : null);
  }
  function navigate(delta: number) {
    setDraft(null);
    setOriginal(false);
    setSplit(null);
    setError('');
    history.navigate(delta);
  }
  // AI 和单张回填都使用完整合成图，只有最终另存时才切分宫格。
  async function prepare(whole: boolean) {
    if (prepared.current?.edit !== edit || prepared.current.whole !== whole) {
      const output = whole && tiles > 1 ? { ...edit, grid: { rows: 1, columns: 1 } } : edit;
      prepared.current = { edit, whole, files: await exportImages(output, filename) };
    }
    return prepared.current.files;
  }
  async function save(mode: EditSaveMode) {
    if (lock.current || !validSize || (mode === 'create' && (!validGrid || !chosen))) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const files = await prepare(mode === 'replace' || tiles === 1);
      if (!mounted.current) return;
      await onSave(files, mode);
      if (mounted.current) close();
    } catch (cause) {
      if (mounted.current)
        setError(
          cause instanceof Error && cause.message !== 'PNG' ? cause.message : t('imageEdit.failed'),
        );
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  useImperativeHandle(view.commands, () => ({
    busy,
    cancelTool: ai
      ? () => setAi(undefined)
      : picking || textEntry
        ? () => {
            setPicking(false);
            setDraft(null);
          }
        : undefined,
    onKeyDown(event) {
      if (ai) return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== 'z')
        return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || target.matches('input, textarea'))
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      if (!busy) navigate(event.shiftKey ? 1 : -1);
    },
  }));

  if (ai) {
    const label = ai === 'source' ? sourceAction?.label : t(ai.label);
    return (
      <section className="media-edit-shell" aria-label={label}>
        <header className="image-edit-heading">
          <Button
            className="image-edit-history"
            variant="ghost"
            autoFocus
            onClick={() => setAi(undefined)}
          >
            <ArrowLeftIcon />
            {t('imageEdit.title')}
          </Button>
          <strong className="image-edit-toolbar">{label}</strong>
          <div className="media-edit-actions">
            <EditorWindowActions
              fullscreen={fullscreen}
              setFullscreen={setFullscreen}
              close={close}
            />
          </div>
        </header>
        <Suspense fallback={<p role="status">{t('common.loading')}</p>}>
          {ai === 'source' ? (
            sourceAction?.render({ image, back: () => setAi(undefined), close })
          ) : (
            <AiEditPanel
              kind={ai.key}
              canvasTarget={canvasTarget}
              initialPrompt={initialPrompt}
              snapshot={async () => (await prepare(true))[0].file}
              onApply={(result) => {
                change({ ...fullImage(result), grid: current.grid }, true);
                setTool('crop');
                setAi(undefined);
              }}
            />
          )}
        </Suspense>
      </section>
    );
  }

  return (
    <div ref={dialog} className="media-edit-shell">
      <header className="image-edit-heading">
        <div className="image-edit-history" inert={busy || undefined}>
          <IconButton
            size="large"
            label={t('frame.undo')}
            disabled={!history.canUndo}
            onClick={() => navigate(-1)}
          >
            <ArrowLeftIcon />
          </IconButton>
          <IconButton
            className="image-edit-desktop-only"
            size="large"
            label={t('frame.redo')}
            disabled={!history.canRedo}
            onClick={() => navigate(1)}
          >
            <ArrowRightIcon />
          </IconButton>
          <IconButton
            className="image-edit-desktop-only"
            size="large"
            label={t('imageEdit.splitCompare')}
            aria-pressed={split !== null}
            onClick={toggleComparison}
          >
            <DividerVerticalIcon />
          </IconButton>
          <Popover.Root>
            <Popover.Trigger asChild>
              <IconButton size="large" label={t('imageEdit.more')}>
                <DotsHorizontalIcon />
              </IconButton>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                className="ui-menu image-edit-panel image-edit-more"
                aria-label={t('imageEdit.more')}
                align="end"
                sideOffset={10}
                collisionPadding={12}
              >
                {sourceAction && (
                  <Popover.Close asChild>
                    <Button variant="ghost" onClick={() => setAi('source')}>
                      {sourceAction.label}
                    </Button>
                  </Popover.Close>
                )}
                <Popover.Close asChild>
                  <Button
                    className="image-edit-mobile-only"
                    variant="ghost"
                    aria-pressed={split !== null}
                    onClick={toggleComparison}
                  >
                    <DividerVerticalIcon />
                    {t('imageEdit.splitCompare')}
                  </Button>
                </Popover.Close>
                <Popover.Close asChild>
                  <Button
                    className="image-edit-mobile-only"
                    variant="ghost"
                    disabled={!history.canRedo}
                    onClick={() => navigate(1)}
                  >
                    <ArrowRightIcon />
                    {t('frame.redo')}
                  </Button>
                </Popover.Close>
                <Popover.Close asChild>
                  <Button
                    variant="ghost"
                    aria-pressed={original}
                    onClick={() => {
                      setSplit(null);
                      setDraft(null);
                      setPicking(false);
                      setOriginal((v) => !v);
                    }}
                  >
                    <EyeOpenIcon />
                    {t('imageEdit.compare')}
                  </Button>
                </Popover.Close>
                <Popover.Close asChild>
                  <Button
                    variant="ghost"
                    disabled={current === history.initial}
                    onClick={() => change(history.initial, true)}
                  >
                    <ResetIcon />
                    {t('imageEdit.reset')}
                  </Button>
                </Popover.Close>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </div>
        <div className="image-edit-toolbar" inert={busy || undefined}>
          <EditTools
            initialPanel={initialPanel}
            tool={tool}
            edit={edit}
            source={source}
            originalSize={base}
            layer={layer}
            selectLayer={selectLayer}
            allowGrid={!saveToInput}
            linked={linked}
            link={() => setLinked(!linked)}
            drawing={drawing}
            draw={setDrawing}
            sample={() => setPicking(true)}
            maxBorder={maxBorder}
            change={change}
            cancel={() => setDraft(null)}
            choose={(next) => {
              setDraft(null);
              setOriginal(false);
              setSplit(null);
              setPicking(false);
              setTool(next);
            }}
          >
            <AiEditAction
              choose={(action) => {
                setInitialPrompt(undefined);
                setAi(action);
              }}
              disabled={busy || !!draft || picking || !validSize || original || split !== null}
            />
          </EditTools>
        </div>
        <div className="media-edit-actions">
          <EditSaveButton
            canvas={saveToCanvas}
            label={saveTitle}
            short={busy ? saveTitle : destinationLabel.short}
            disabled={
              busy ||
              !validSize ||
              (!saveToCanvas && (!validGrid || !chosen)) ||
              original ||
              textEntry
            }
            count={chosen}
            canCreate={validGrid && chosen > 0}
            replaceLabel={t(tiles > 1 ? 'imageEdit.replaceWithWhole' : 'imageEdit.replaceNode')}
            save={(mode) => void save(mode)}
          />
          <EditorWindowActions
            fullscreen={fullscreen}
            setFullscreen={setFullscreen}
            close={close}
            disabled={busy}
          />
        </div>
      </header>
      <div className="image-edit-work" inert={busy || undefined}>
        <EditCanvas
          selectedLayer={layer?.id}
          selectLayer={selectLayer}
          initial={history.initial}
          current={current}
          edit={edit}
          tool={tool}
          original={original}
          split={split}
          setSplit={setSplit}
          linked={linked}
          drawing={drawing}
          picking={picking}
          picked={(fill) => {
            setPicking(false);
            change({ ...edit, fill }, true);
          }}
          maxBorder={maxBorder}
          change={change}
          cancel={() => setDraft(null)}
        />
      </div>
      {picking && (
        <p className="ui-floating image-edit-pick-hint" role="status">
          {t('imageEdit.sampleHint')}
          <IconButton size="small" label={t('common.close')} onClick={() => setPicking(false)}>
            <Cross2Icon />
          </IconButton>
        </p>
      )}
      {(error || !allowed) && (
        <p className="form-error" role="alert">
          {error || t(validGrid ? 'imageEdit.limit' : 'imageEdit.gridLimit')}
        </p>
      )}
    </div>
  );
}

export default function ImageEditor({ src, ...props }: EditorProps) {
  const image = useCanvasImage(src);
  if (image) return <Editor key={src} image={image} {...props} />;
  return props.view.loading(image === null ? t('frame.previewUnavailable') : undefined);
}
