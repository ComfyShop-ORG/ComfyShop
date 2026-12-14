import { useState, useDeferredValue, useLayoutEffect, useRef } from 'react';
import type { DragEvent, RefObject } from 'react';
import { ArrowLeftIcon, Cross2Icon, PlusIcon } from '@radix-ui/react-icons';
import type { Asset, Artifact } from '@comfyshop/api-client';
import { Button, IconButton, Collapsible, ToggleGroup, SearchField } from '@comfyshop/ui';
import { t } from '../../app/i18n';
import { useExecutions, useWorks } from '../../app/use-workspace';
import { useArtifactPages } from '../../components/artifact-collection';
import { executionCard } from '../../components/execution-collection';
import { workCardView } from '../../components/media-cards';
import { MediaCollection } from '../../components/media-grid';
import { useAction } from '../../components/use-action';
import { useLibraryAssets } from '../assets/asset-queries';
import { assetCardView } from '../assets/asset-library-collection';
import { TvPreviewDialog } from './tv-preview-dialog';

export type TvResource = Asset | Artifact;
type Source = { workId?: string; executionId?: string; title: string };
type Browse = { scrollRoot: HTMLElement; search: string; open: (source: Source) => void };
function Works({ scrollRoot, search, open }: Browse) {
  const query = useWorks({ scope: 'mine', search: search || undefined });
  return (
    <MediaCollection
      query={query}
      scrollRoot={scrollRoot}
      resetKey={'works:' + search}
      view={(item) => workCardView(item)}
      label={t('workCollection.works')}
      emptyLabel={t('workCollection.noWorksYet')}
      onOpen={(work) => open({ workId: work.id, title: work.title })}
    />
  );
}
function Results({ scrollRoot, search, open }: Browse) {
  const query = useExecutions(
    undefined,
    undefined,
    undefined,
    search ? { workflow_name: search } : undefined,
  );
  return (
    <MediaCollection
      query={query}
      scrollRoot={scrollRoot}
      resetKey={'results:' + search}
      view={executionCard(false)}
      label={t('taskDetails.results')}
      emptyLabel={t('executionCollection.noResultsYet')}
      onOpen={(item) => open({ executionId: item.id, title: item.workflowName })}
    />
  );
}

type Items = {
  scrollRoot: HTMLElement;
  onOpen: (item: TvResource, trigger: HTMLElement) => void;
  drag: (item: TvResource) => ((event: DragEvent<HTMLButtonElement>) => void) | undefined;
};
function Assets({ search, drag, ...props }: Items & { search: string }) {
  const { query, resetKey } = useLibraryAssets({ search });
  return (
    <MediaCollection
      {...props}
      query={query}
      resetKey={resetKey}
      label={t('assetLibrary.title')}
      emptyLabel={t(search ? 'assetLibrary.noMatches' : 'assetLibrary.empty')}
      view={(item) => ({ ...assetCardView(item), onDragStart: drag(item) })}
    />
  );
}
function Outputs({ source, drag, ...props }: Items & { source: Source }) {
  const query = useArtifactPages(
    source.workId ? { workId: source.workId } : { executionId: source.executionId! },
  );
  return (
    <MediaCollection
      {...props}
      query={query}
      resetKey={source.workId ?? source.executionId!}
      label={source.title}
      emptyLabel={t('artifactCollection.noOutputsYet')}
      view={(item) => ({
        media: item.media,
        title: item.filename,
        label: t('assetLibrary.preview', item.filename),
        onDragStart: drag(item),
      })}
    />
  );
}

export function TvResources({
  panelRef,
  onClose,
  onAdd,
  onDrag,
  onStudio,
}: {
  panelRef: RefObject<HTMLDivElement | null>;
  onClose: () => void;
  onAdd?: (item: TvResource) => Promise<void>;
  onDrag: (event: DragEvent, item: TvResource) => void;
  onStudio: () => void;
}) {
  const [tab, setTab] = useState('assets');
  const [source, setSource] = useState<Source>();
  const [text, setText] = useState('');
  const search = useDeferredValue(text.trim());
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [preview, setPreview] = useState<{ item: TvResource; trigger: HTMLElement }>();
  const action = useAction();
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  const title = t('tv.resources');
  const label =
    tab === 'assets'
      ? t('assetLibrary.search')
      : tab === 'results'
        ? t('workspaceResults.searchByName')
        : t('tv.resourceSearch');
  const choices = [
    ['assets', t('assetLibrary.title')],
    ['works', t('workCollection.works')],
    ['results', t('taskDetails.results')],
  ];
  const items: Items | undefined = root
    ? {
        scrollRoot: root,
        onOpen: (item, trigger) => {
          action.clearError();
          setPreview({ item, trigger });
        },
        drag: (item) =>
          onAdd && item.media.kind !== '3d' ? (event) => onDrag(event, item) : undefined,
      }
    : undefined;
  return (
    <Collapsible.Content
      ref={panelRef}
      className="tv-locator ui-floating"
      role="region"
      aria-label={title}
    >
      <header className="tv-locator-header">
        <h2 ref={heading} tabIndex={-1}>
          {title}
        </h2>
        {onAdd && (
          <Button size="small" onClick={onStudio}>
            {t('tv.studio')}
          </Button>
        )}
        <IconButton label={t('common.close')} onClick={onClose}>
          <Cross2Icon />
        </IconButton>
      </header>
      <div className="tv-resource-filters">
        <ToggleGroup.Root
          className="tv-action-row"
          type="single"
          aria-label={title}
          value={tab}
          onValueChange={(next) => {
            if (next) {
              setTab(next);
              setSource(undefined);
              setText('');
            }
          }}
        >
          {choices.map(([value, name]) => (
            <ToggleGroup.Item key={value} value={value} asChild>
              <Button size="small" variant={tab === value ? 'secondary' : 'ghost'}>
                {name}
              </Button>
            </ToggleGroup.Item>
          ))}
        </ToggleGroup.Root>
        {source ? (
          <Button size="small" variant="ghost" onClick={() => setSource(undefined)}>
            <ArrowLeftIcon />
            <span className="tv-locator-entry-label">{source.title}</span>
          </Button>
        ) : (
          <SearchField
            aria-label={label}
            placeholder={label}
            clearLabel={t('app.clearSearch')}
            maxLength={120}
            value={text}
            onValueChange={setText}
          />
        )}
      </div>
      <div className="tv-locator-scroll" ref={setRoot}>
        {items &&
          (source ? (
            <Outputs {...items} source={source} />
          ) : tab === 'assets' ? (
            <Assets {...items} search={search} />
          ) : tab === 'works' ? (
            <Works scrollRoot={items.scrollRoot} search={search} open={setSource} />
          ) : (
            <Results scrollRoot={items.scrollRoot} search={search} open={setSource} />
          ))}
      </div>
      {onAdd && <footer className="form-hint">{t('tv.resourceHelp')}</footer>}
      {preview && (
        <TvPreviewDialog
          download
          item={preview.item}
          title={preview.item.filename}
          onClose={() => {
            if (!action.busy) setPreview(undefined);
          }}
          restoreFocus={() => preview.trigger.focus({ preventScroll: true })}
          actions={
            onAdd &&
            preview.item.media.kind !== '3d' && (
              <>
                {action.error && (
                  <span role="alert" className="form-error">
                    {action.error}
                  </span>
                )}
                <Button
                  size="small"
                  variant="primary"
                  disabled={action.busy}
                  onClick={() =>
                    void action.run(async () => {
                      await onAdd(preview.item);
                      setPreview(undefined);
                    })
                  }
                >
                  <PlusIcon />
                  {t('tv.placeResource')}
                </Button>
              </>
            )
          }
        />
      )}
    </Collapsible.Content>
  );
}
