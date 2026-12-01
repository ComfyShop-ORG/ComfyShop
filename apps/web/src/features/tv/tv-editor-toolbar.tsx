import { useContext, useLayoutEffect, useRef, useState } from 'react';
import type { MouseEventHandler, RefObject } from 'react';
import { Link, useNavigate } from 'react-router';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CursorArrowIcon,
  FrameIcon,
  HandIcon,
  LayersIcon,
  ListBulletIcon,
  PlusIcon,
  TrashIcon,
} from '@radix-ui/react-icons';
import { Button, Collapsible, IconButton, Input } from '@comfyshop/ui';
import { t } from '../../app/i18n';
import { tvListPath, tvOverviewPath, tvPath } from '../../app/tv-route';
import { ScopedWorkspace } from '../../app/workspace-scope';
import { TvManageMenu } from './tv-manage-menu';
import { TvSwitchMenu } from './tv-switch-menu';
import type { useTvDocument } from './use-tv-document';

export function TvViews({
  tvId,
  overview = false,
  onOverviewClick,
}: {
  tvId: string;
  overview?: boolean;
  onOverviewClick?: MouseEventHandler<HTMLAnchorElement>;
}) {
  const target = useContext(ScopedWorkspace)?.target;
  return (
    <nav className="tv-view-tabs" aria-label={t('tv.view')}>
      <Button variant="ghost" size="small" asChild>
        <Link to={tvPath(target, tvId)} aria-current={!overview ? 'page' : undefined}>
          {t('tv.canvas')}
        </Link>
      </Button>
      <Button variant="ghost" size="small" asChild>
        <Link
          to={tvOverviewPath(tvId, target)}
          aria-current={overview ? 'page' : undefined}
          onClick={onOverviewClick}
        >
          {t('tv.overview')}
        </Link>
      </Button>
    </nav>
  );
}

export function TvEditorToolbar({
  tvId,
  document,
  title,
  editable,
  selecting,
  canArrange,
  arranging,
  addButton,
  arrangeButton,
  locatorButton,
  onAdd,
  onArrange,
  onTool,
}: {
  tvId: string;
  document: ReturnType<typeof useTvDocument>;
  title: string;
  editable: boolean;
  selecting: boolean;
  canArrange: boolean;
  arranging: boolean;
  addButton: RefObject<HTMLButtonElement | null>;
  arrangeButton: RefObject<HTMLButtonElement | null>;
  locatorButton: RefObject<HTMLButtonElement | null>;
  onAdd: () => void;
  onArrange: () => void;
  onTool: (tool: 'pan' | 'select') => void;
}) {
  const [titleDraft, setTitleDraft] = useState<string>();
  const titleInput = useRef<HTMLInputElement>(null);
  const titleButton = useRef<HTMLButtonElement>(null);
  const cancelTitleEdit = useRef(false);
  const restoreTitleFocus = useRef(false);
  const navigate = useNavigate();
  const target = useContext(ScopedWorkspace)?.target;
  const editingTitle = editable && titleDraft !== undefined;

  useLayoutEffect(() => {
    if (editingTitle) {
      titleInput.current?.focus({ preventScroll: true });
      titleInput.current?.select();
    } else if (restoreTitleFocus.current) {
      restoreTitleFocus.current = false;
      titleButton.current?.focus({ preventScroll: true });
    }
  }, [editingTitle]);

  function commitTitle() {
    const name = titleDraft?.trim();
    if (editingTitle && !cancelTitleEdit.current && name) document.rename(name);
    setTitleDraft(undefined);
  }

  return (
    <header className="tv-editor-toolbar" inert={arranging}>
      <div className="tv-editor-identity ui-glass ui-floating">
        <Button
          size="small"
          variant="ghost"
          className="tv-back"
          aria-label={t('tv.back')}
          onClick={() => {
            commitTitle();
            void document
              .flush()
              .then(() => navigate(tvListPath(target, document.data?.archivedAt != null)))
              .catch(() => undefined);
          }}
        >
          <ArrowLeftIcon aria-hidden="true" />
          <span className="tv-back-label">{t('tv.back')}</span>
        </Button>
        <TvSwitchMenu document={document} />
        <h1 className="tv-name" aria-label={title}>
          {editingTitle && (
            <Input
              ref={titleInput}
              className="tv-name-input"
              aria-label={t('tv.name')}
              value={titleDraft}
              maxLength={80}
              onChange={(event) => setTitleDraft(event.target.value)}
              onBlur={commitTitle}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key !== 'Enter' && event.key !== 'Escape') return;
                event.preventDefault();
                event.stopPropagation();
                cancelTitleEdit.current = event.key === 'Escape';
                restoreTitleFocus.current = true;
                event.currentTarget.blur();
              }}
            />
          )}
          {!editingTitle &&
            (editable ? (
              <Button
                ref={titleButton}
                className="tv-name-button"
                size="small"
                variant="ghost"
                title={title}
                aria-label={t('tv.renameTitle', title)}
                onClick={() => {
                  cancelTitleEdit.current = false;
                  setTitleDraft(title);
                }}
              >
                {title}
              </Button>
            ) : (
              <span className="tv-name-text" title={title}>
                {title}
              </span>
            ))}
        </h1>
        <TvManageMenu document={document} />
        {document.data?.archivedAt != null && (
          <span className="form-hint">{t('projects.archived')}</span>
        )}
        {editable && (
          <span className="tv-save-status" role="status">
            {t(
              document.failure
                ? 'tv.unsaved'
                : document.dirty || document.saving
                  ? 'tv.saving'
                  : 'tv.saved',
            )}
          </span>
        )}
      </div>
      <div className="tv-editor-tools ui-glass ui-floating">
        <TvViews
          tvId={tvId}
          onOverviewClick={(event) => {
            if (
              event.button !== 0 ||
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              event.altKey
            )
              return;
            event.preventDefault();
            commitTitle();
            void document
              .flush()
              .then(() => navigate(tvOverviewPath(tvId, target)))
              .catch(() => undefined);
          }}
        />
        <Collapsible.Trigger asChild>
          <IconButton ref={locatorButton} label={t('tv.nodeLocator')}>
            <ListBulletIcon aria-hidden="true" />
          </IconButton>
        </Collapsible.Trigger>
        {editable && (
          <>
            <Button ref={addButton} size="small" variant="primary" onClick={() => onAdd()}>
              <PlusIcon />
              {t('tv.addNode')}
            </Button>
            <Button
              ref={arrangeButton}
              size="small"
              disabled={!canArrange}
              aria-expanded={arranging}
              onClick={onArrange}
            >
              {t('tv.arrangeNodes')}
            </Button>
            <div className="tv-tool-group" aria-label={t('tv.canvasMode')}>
              <IconButton
                label={t('tv.pan')}
                aria-pressed={!selecting}
                onClick={() => onTool('pan')}
              >
                <HandIcon />
              </IconButton>
              <IconButton
                label={t('tv.select')}
                aria-pressed={selecting}
                onClick={() => onTool('select')}
              >
                <CursorArrowIcon />
              </IconButton>
            </div>
            <div className="tv-tool-group">
              <IconButton label={t('tv.undo')} onClick={document.undo} disabled={!document.canUndo}>
                <ArrowLeftIcon />
              </IconButton>
              <IconButton label={t('tv.redo')} onClick={document.redo} disabled={!document.canRedo}>
                <ArrowRightIcon />
              </IconButton>
            </div>
          </>
        )}
      </div>
    </header>
  );
}

export function TvSelectionActions({
  onGroup,
  onUngroup,
  onDelete,
}: {
  onGroup?: () => void;
  onUngroup?: () => void;
  onDelete: () => void;
}) {
  return (
    <section
      className="tv-node-actions ui-floating nodrag nopan"
      aria-label={t('tv.selectionActions')}
    >
      {onGroup && (
        <Button size="small" aria-label={t('tv.groupSelection')} onClick={onGroup}>
          <FrameIcon />
          {t('tv.group')}
        </Button>
      )}
      {onUngroup && (
        <Button size="small" aria-label={t('tv.ungroupSelection')} onClick={onUngroup}>
          <LayersIcon />
          {t('tv.ungroup')}
        </Button>
      )}
      <IconButton label={t('tv.deleteNode')} onClick={onDelete}>
        <TrashIcon />
      </IconButton>
    </section>
  );
}
