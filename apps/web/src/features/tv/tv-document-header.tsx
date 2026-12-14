import { useContext, useLayoutEffect, useRef, useState } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { ArrowLeftIcon } from '@radix-ui/react-icons';
import { Button, Input } from '@comfyshop/ui';
import type { Tv } from '@comfyshop/api-client';
import { t } from '../../app/i18n';
import { tvListPath, tvOverviewPath, tvPath } from '../../app/tv-route';
import { ScopedWorkspace } from '../../app/workspace-scope';
import { collectionTab } from '../../components/collection-tabs';
import { focusTextEnd } from '../../components/focus-text-end';
import { ActiveMark } from '../../motion';
import { TvManageMenu } from './tv-manage-menu';
import { TvSwitchMenu } from './tv-switch-menu';
import type { useTvDocument } from './use-tv-document';

export function TvDocumentHeader({
  tv,
  document,
  overview = false,
  inert,
  timelineActions,
  assistant,
  children,
}: {
  tv: Tv;
  document: ReturnType<typeof useTvDocument>;
  overview?: boolean;
  inert?: boolean;
  timelineActions?: ReactNode;
  assistant?: ReactNode;
  children?: ReactNode;
}) {
  const workspaceScope = useContext(ScopedWorkspace)?.target;
  const navigate = useNavigate();
  const location = useLocation();
  const [titleDraft, setTitleDraft] = useState<string>();
  const titleButton = useRef<HTMLButtonElement>(null);
  const cancelTitleEdit = useRef(false);
  const restoreTitleFocus = useRef(false);
  const title = document.document?.name ?? tv.name;
  const archived = tv.archivedAt !== null;
  const { editable } = document;
  const canRename = editable && !overview;
  const editingTitle = canRename && titleDraft !== undefined;
  const listPath = tvListPath(workspaceScope, archived);
  const lastTab = (location.state as { tvOverviewTab?: string } | null)?.tvOverviewTab;
  const tab = collectionTab(
    overview ? new URLSearchParams(location.search).get('tab') : (lastTab ?? null),
  );
  const overviewPath = tvOverviewPath(tv.id, workspaceScope, tab === 'results' ? undefined : tab);

  useLayoutEffect(() => {
    if (!editingTitle && restoreTitleFocus.current) {
      restoreTitleFocus.current = false;
      titleButton.current?.focus({ preventScroll: true });
    }
  }, [editingTitle]);

  function commitTitle() {
    const name = titleDraft?.trim();
    if (editingTitle && !cancelTitleEdit.current && name) document.rename(name);
    setTitleDraft(undefined);
  }

  function leaveCanvas(event: MouseEvent<HTMLAnchorElement>, path: string) {
    if (
      overview ||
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
      .then(() => navigate(path))
      .catch(() => undefined);
  }

  const backLabel = t('tv.back');
  return (
    <header className="tv-document-header ui-toolbar" inert={inert}>
      <div className="tv-document-layout">
        <div className="tv-editor-identity ui-glass ui-floating">
          <Button size="small" variant="ghost" className="ui-toolbar-action" asChild>
            <Link
              to={listPath}
              aria-label={backLabel}
              onClick={(event) => leaveCanvas(event, listPath)}
            >
              <ArrowLeftIcon aria-hidden="true" />
              <span className="ui-toolbar-label">{backLabel}</span>
            </Link>
          </Button>
          <h1 className="tv-name" aria-label={title}>
            {editingTitle ? (
              <Input
                ref={focusTextEnd}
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
            ) : canRename ? (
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
            )}
          </h1>
          {!timelineActions && <TvSwitchMenu document={document} />}
          {!timelineActions && <TvManageMenu document={document} />}
          {archived && <span className="form-hint">{t('projects.archived')}</span>}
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
          {timelineActions}
        </div>
        {!timelineActions && (
          <>
            {children}
            <div className="tv-view-controls ui-glass ui-floating">
              {assistant}
              <nav className="tv-view-tabs" aria-label={t('tv.view')}>
                <Button variant="ghost" size="small" asChild>
                  <Link
                    to={tvPath(workspaceScope, tv.id)}
                    state={tab === 'results' ? undefined : { tvOverviewTab: tab }}
                    aria-current={!overview ? 'page' : undefined}
                  >
                    {!overview && <ActiveMark group="tv-views" />}
                    {t('tv.canvas')}
                  </Link>
                </Button>
                <Button variant="ghost" size="small" asChild>
                  <Link
                    to={overviewPath}
                    aria-current={overview ? 'page' : undefined}
                    onClick={(event) => leaveCanvas(event, overviewPath)}
                  >
                    {overview && <ActiveMark group="tv-views" />}
                    {t('tv.overview')}
                  </Link>
                </Button>
              </nav>
            </div>
          </>
        )}
      </div>
    </header>
  );
}
