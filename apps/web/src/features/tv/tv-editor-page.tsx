import '@xyflow/react/dist/base.css';
import '../../styles/tv.css';
import { useParams, useSearchParams, Link } from 'react-router';
import { Button } from '@comfyshop/ui';
import { ReactFlowProvider } from '@xyflow/react';
import { t } from '../../app/i18n';
import { tvPath } from '../../app/tv-route';
import { useWorkspace } from '../../app/use-workspace';
import { TvCanvasEditor } from './tv-canvas';
import { TvOverview } from './tv-overview';
import type { TvOverviewActions } from './tv-overview';
import { useTvDocument } from './use-tv-document';

export default function TvEditorPage(actions: TvOverviewActions) {
  const { tvId } = useParams();
  return tvId && <TvDocument key={tvId} id={tvId} {...actions} />;
}

function TvDocument({ id, ...actions }: TvOverviewActions & { id: string }) {
  const { workspaceScope } = useWorkspace();
  const document = useTvDocument(id);
  const [params] = useSearchParams();
  if (!document.data) {
    return (
      <main className="tv-editor">
        <div className="tv-editor-top">
          <header className="tv-editor-toolbar">
            <div className="tv-editor-identity ui-glass ui-floating">
              <Button variant="ghost" size="small" asChild>
                <Link to={tvPath(workspaceScope)}>{t('tv.back')}</Link>
              </Button>
            </div>
          </header>
          <div className="tv-banner" role={document.query.error ? 'alert' : 'status'}>
            {document.query.error?.message ?? t('common.loading')}
            {document.query.error && (
              <Button size="small" onClick={() => void document.query.refetch()}>
                {t('app.retry')}
              </Button>
            )}
          </div>
        </div>
      </main>
    );
  }
  if (params.get('view') === 'overview')
    return <TvOverview tv={document.data} document={document} {...actions} />;
  return (
    <ReactFlowProvider>
      <TvCanvasEditor document={document} data={document.data} />
    </ReactFlowProvider>
  );
}
