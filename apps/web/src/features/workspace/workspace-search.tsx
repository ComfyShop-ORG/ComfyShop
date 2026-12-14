import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as DialogKeyboardEvent, MouseEventHandler } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Link, useLocation, useNavigate } from 'react-router';
import { MagnifyingGlassIcon } from '@radix-ui/react-icons';
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  SearchField,
  VisuallyHidden,
} from '@comfyshop/ui';
import type {
  Asset,
  Work,
  Workflow,
  WorkspaceSearchResult,
  WorkspaceSearchSource,
} from '@comfyshop/api-client';
import { MediaMasonry } from '@comfyshop/media';
import type { MediaRendererProps } from '@comfyshop/media';
import { layout } from '@comfyshop/tokens';
import { t } from '../../app/i18n';
import { locale } from '../../app/language';
import { tvPath } from '../../app/tv-route';
import { useMediaQuery } from '../../app/use-media-query';
import { useWorkflowPages, useWorks, useWorkspace } from '../../app/use-workspace';
import { workflowCatalogSearch } from '../../app/workflow-route';
import {
  projectsPath,
  ScopedWorkspace,
  workspacePath,
  workspaceSelectionPath,
} from '../../app/workspace-scope';
import type { WorkspaceTarget } from '../../app/workspace-scope';
import { CardActions } from '../../components/card-actions';
import { CollectionStatus } from '../../components/collection-status';
import { WorkflowCard, workCardView } from '../../components/media-cards';
import { MediaGridCard } from '../../components/media-grid';
import { collectionFeed } from '../../components/use-collection-navigation';
import { ProjectCard, TvCard } from '../../components/workspace-record-list';
import { assetCardView } from '../assets/asset-library-collection';
import { useLibraryAssets } from '../assets/asset-queries';
import { useProjectPages } from '../projects/project-queries';
import { useTvPages } from '../tv/tv-queries';

type SearchMatch = WorkspaceSearchResult & { id: string };

const kindLabel = {
  project: 'workspaceSearch.kindProject',
  tv: 'tv.canvas',
  workflow: 'workspaceSearch.kindWorkflow',
  work: 'workspaceSearch.kindWork',
  asset: 'workspaceSearch.kindAsset',
} as const;

const publicSource: WorkspaceSearchSource = { kind: 'public', id: null, name: null };

function searchMatch(result: WorkspaceSearchResult): SearchMatch {
  return { ...result, id: result.kind + ':' + result.item.id };
}

function sourceDetail(source: WorkspaceSearchSource) {
  switch (source.kind) {
    case 'personal':
      return t('workspaceSearch.personal');
    case 'shared':
      return t('workspaceSearch.sharedSource', source.name);
    case 'team':
      return source.name;
    default:
      return t('workspaceSearch.publicSource');
  }
}

function resultWorkspace(source: WorkspaceSearchSource): WorkspaceTarget | undefined {
  if (!source.id || source.kind === 'public') return;
  // 自己的个人空间用账户直链在选中团队时进入个人上下文。
  return { kind: source.kind === 'team' ? 'team' : 'shared', id: source.id };
}

function resultPagePath(path: string, source: WorkspaceSearchSource) {
  if (source.kind === 'team' && source.id) return workspaceSelectionPath(path, source.id);
  if (source.kind === 'personal') return workspaceSelectionPath(path);
  return path;
}

const recentSections = [
  { kind: 'workflow', label: t('app.workflows') },
  { kind: 'project', label: t('projects.title') },
  { kind: 'tv', label: t('tv.canvas') },
  { kind: 'asset', label: t('assetLibrary.title') },
  { kind: 'work', label: t('workCollection.works') },
] as const;

const SearchCardActions = createContext<{
  followLink: MouseEventHandler<HTMLAnchorElement>;
  openAsset: (asset: Asset, source: WorkspaceSearchSource) => void;
  openWorkflow: (workflow: Workflow, target?: WorkspaceTarget) => void;
  openWork: (work: Work, target?: WorkspaceTarget) => void;
} | null>(null);

function SearchCard({ data, index, width }: MediaRendererProps<SearchMatch>) {
  const { followLink, openAsset, openWorkflow, openWork } = useContext(SearchCardActions)!;
  const cardActions = useContext(CardActions);
  const current = useContext(ScopedWorkspace)?.target;
  const { source } = data;
  const target = resultWorkspace(source);
  const shared = source.kind === 'shared' ? target : undefined;
  const compactDetail = t(kindLabel[data.kind]) + ' · ' + sourceDetail(source);
  if (data.kind === 'project')
    return (
      <ProjectCard
        data={data.item}
        index={index}
        width={width}
        href={resultPagePath(projectsPath(shared, data.item.id), source)}
        onClick={followLink}
        compactDetail={compactDetail}
        compact
      />
    );
  if (data.kind === 'tv')
    return (
      <TvCard
        data={data.item}
        index={index}
        width={width}
        href={resultPagePath(tvPath(shared, data.item.id), source)}
        onClick={followLink}
        compactDetail={compactDetail}
        compact
      />
    );
  if (data.kind === 'workflow') {
    const canUseSpaceFavorite =
      source.kind === 'public' ||
      (source.kind === 'personal' && !current) ||
      (source.kind === 'team' && current?.id === source.id);
    return (
      <CardActions.Provider
        value={{
          ...cardActions,
          openWorkflow: (workflow) => openWorkflow(workflow, target),
          workflowAction: canUseSpaceFavorite ? cardActions.workflowAction : null,
        }}
      >
        <WorkflowCard
          data={data.item}
          index={index}
          width={width}
          compactDetail={compactDetail}
          compact
        />
      </CardActions.Provider>
    );
  }
  if (data.kind === 'work')
    return (
      <MediaGridCard
        id={data.item.id}
        card={workCardView(data.item)}
        index={index}
        width={width}
        onOpen={() => openWork(data.item, target)}
        compactDetail={compactDetail}
        compact
      />
    );
  return (
    <MediaGridCard
      id={data.item.id}
      card={assetCardView(data.item)}
      index={index}
      width={width}
      onOpen={() => openAsset(data.item, source)}
      compactDetail={compactDetail}
      compact
    />
  );
}

function RecentCards({
  items,
  columns,
  scrollRoot,
}: {
  items: SearchMatch[];
  columns: number;
  scrollRoot: HTMLDivElement;
}) {
  return (
    <div
      className="workspace-search-recent"
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
    >
      {recentSections.map(({ kind, label }) => {
        const recent = items.filter((item) => item.kind === kind).slice(0, columns);
        const span = recent.length >= layout.columnsDesktop ? columns : recent.length;
        return (
          recent.length > 0 && (
            <section
              key={kind}
              className="workspace-search-section"
              style={{ gridColumn: `span ${span}` }}
            >
              <h3>{label}</h3>
              <MediaMasonry
                items={recent}
                columns={recent.length}
                itemHeightEstimate={120}
                render={SearchCard}
                scrollRoot={scrollRoot}
                resetKey={kind}
                label={label}
              />
            </section>
          )
        );
      })}
    </div>
  );
}

function RecentSearchCards({
  columns,
  scrollRoot,
}: {
  columns: number;
  scrollRoot: HTMLDivElement;
}) {
  const { state, workspaceTeam } = useWorkspace();
  const hasWorkspace = !!state.userId;
  const source: WorkspaceSearchSource = workspaceTeam
    ? { kind: 'team', id: workspaceTeam.id, name: workspaceTeam.name }
    : { kind: 'personal', id: state.userId, name: null };
  const filters = { search: '', category: 'all' as const, sort: 'updated' as const };
  const projects = useProjectPages({ enabled: hasWorkspace });
  const tvs = useTvPages('', false, hasWorkspace);
  const owned = useWorkflowPages(hasWorkspace ? { ...filters, scope: 'mine' } : undefined).pages;
  const favorites = useWorkflowPages(
    hasWorkspace ? { ...filters, scope: 'favorites' } : undefined,
  ).pages;
  const publicWorkflows = useWorkflowPages(
    !hasWorkspace ? { ...filters, scope: 'public' } : undefined,
  ).pages;
  const works = useWorks({ search: '', enabled: !hasWorkspace });
  const { query: assets } = useLibraryAssets({ search: '' });
  const queries = hasWorkspace
    ? [projects, tvs, owned, favorites, assets]
    : [publicWorkflows, works];
  if (queries.some((query) => query.isPending))
    return (
      <p className="inline-status" role="status">
        {t('common.loading')}
      </p>
    );

  const workflows = new Map(
    (hasWorkspace
      ? [...collectionFeed(favorites).items, ...collectionFeed(owned).items]
      : collectionFeed(publicWorkflows).items
    ).map((item) => [item.id, item]),
  );
  const workflowItems = Array.from(workflows.values()).sort((a, b) => b.updated - a.updated);
  const items = [
    ...workflowItems.map((item) => {
      const belongsHere = workspaceTeam
        ? item.teamId === workspaceTeam.id
        : !item.teamId && item.owner === state.userId;
      return searchMatch({ kind: 'workflow', source: belongsHere ? source : publicSource, item });
    }),
    ...(hasWorkspace
      ? [
          ...collectionFeed(projects).items.map((item) =>
            searchMatch({ kind: 'project', source, item }),
          ),
          ...collectionFeed(tvs).items.map((item) => searchMatch({ kind: 'tv', source, item })),
          ...collectionFeed(assets).items.map((item) =>
            searchMatch({ kind: 'asset', source, item }),
          ),
        ]
      : collectionFeed(works).items.map((item) =>
          searchMatch({ kind: 'work', source: publicSource, item }),
        )),
  ];
  const failed = queries.filter((query) => query.error);
  return (
    <>
      <RecentCards items={items} columns={columns} scrollRoot={scrollRoot} />
      <CollectionStatus
        pending={false}
        empty={!items.length}
        error={failed[0]?.error ?? null}
        label={t(hasWorkspace ? 'workspaceSearch.empty' : 'workspaceSearch.emptyPublic')}
        retry={() => Promise.all(failed.map((query) => query.refetch({ cancelRefetch: false })))}
      />
    </>
  );
}

export function WorkspaceSearch({
  openWorkflow,
  openWork,
}: {
  openWorkflow: (workflow: Workflow, source: HTMLElement, target?: WorkspaceTarget) => void;
  openWork: (work: Work, source: HTMLElement, target?: WorkspaceTarget) => void;
}) {
  const { identityApi, state } = useWorkspace();
  const location = useLocation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const chosen = useRef<'page' | 'preview' | null>(null);
  const term = text.trim();
  const title = t('workspaceSearch.title');
  const placeholder = t('workspaceSearch.placeholder');
  const catalogParams = location.pathname === '/' ? location.search : '';
  const catalogTerm = workflowCatalogSearch(new URLSearchParams(catalogParams));
  const catalogLink = new URLSearchParams(catalogParams);
  catalogLink.set('q', search);
  const narrow = useMediaQuery('(max-width: 440px)');
  const compact = useMediaQuery('(max-width: 600px)');
  const columns = narrow
    ? layout.columnsSmall
    : compact
      ? layout.columnsMedium
      : layout.columnsLarge;
  const activeSearch = open && term === search ? search : '';
  const results = useInfiniteQuery({
    queryKey: ['workspace-search', state.userId, activeSearch],
    enabled: !!activeSearch,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: 'always',
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      identityApi.search({ search: activeSearch, cursor: pageParam }, signal),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
  const feed = collectionFeed(results);
  const firstPage = results.data?.pages[0];
  const resultCount =
    term === search && firstPage?.total != null
      ? t('workspaceSearch.resultCount', firstPage.total.toLocaleString(locale))
      : undefined;
  const items = Array.from(
    new Map(
      feed.items.map((match) => {
        const item = searchMatch(match);
        return [item.id, item];
      }),
    ).values(),
  );

  const changeOpen = useCallback(
    (next: boolean) => {
      if (next) {
        chosen.current = null;
        setText(catalogTerm);
        setSearch(catalogTerm.trim());
      }
      setOpen(next);
    },
    [catalogTerm],
  );
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.shiftKey ||
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== 'k'
      )
        return;
      if (
        document.querySelector(
          '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]',
        )
      )
        return;
      event.preventDefault();
      changeOpen(true);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [changeOpen]);
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => setSearch(term), 250);
    return () => window.clearTimeout(timer);
  }, [open, term]);

  function closeForSelection(destination: 'page' | 'preview') {
    if (chosen.current) return false;
    chosen.current = destination;
    setOpen(false);
    return true;
  }
  const followLink: MouseEventHandler<HTMLAnchorElement> = (event) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey
    )
      return;
    if (!closeForSelection('page')) event.preventDefault();
  };
  function openAsset(asset: Asset, source: WorkspaceSearchSource) {
    if (!closeForSelection('preview')) return;
    const shared = source.kind === 'shared' ? resultWorkspace(source) : undefined;
    const path =
      workspacePath(shared, 'assets') + '?' + new URLSearchParams({ asset: asset.id }).toString();
    void navigate(resultPagePath(path, source));
  }

  function browseCards(event: DialogKeyboardEvent<HTMLDivElement>) {
    if (
      event.nativeEvent.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    if (!['Enter', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
    const cards = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('.media-card-open'));
    const inInput = event.target === input.current;
    const index = cards.findIndex((card) => card === event.target);
    if (event.key === 'Enter') {
      if (inInput && cards[0]) {
        event.preventDefault();
        cards[0].click();
      }
      return;
    }
    if (!inInput && index < 0) return;
    const next = event.key === 'ArrowDown' ? cards[index + 1] : (cards[index - 1] ?? input.current);
    if (next) {
      event.preventDefault();
      next.focus();
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={changeOpen}>
      <Dialog.Trigger asChild>
        <Button
          ref={trigger}
          className="workspace-search-trigger"
          aria-label={title}
          aria-keyshortcuts="Meta+K Control+K"
        >
          <MagnifyingGlassIcon aria-hidden="true" />
          <span>{title}</span>
          <kbd aria-hidden="true">
            {/Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘ K' : 'Ctrl K'}
          </kbd>
        </Button>
      </Dialog.Trigger>
      <DialogContent
        className="result-dialog workspace-search-dialog"
        placement="top"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          input.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (chosen.current === 'preview') event.preventDefault();
        }}
        onKeyDown={browseCards}
      >
        <VisuallyHidden.Root asChild>
          <Dialog.Title>{title}</Dialog.Title>
        </VisuallyHidden.Root>
        <VisuallyHidden.Root asChild>
          <Dialog.Description>{placeholder}</Dialog.Description>
        </VisuallyHidden.Root>
        <div className="workspace-search-toolbar">
          <DialogClose label={t('common.close')} />
          <SearchField
            ref={input}
            aria-label={title}
            placeholder={placeholder}
            clearLabel={t('app.clearSearch')}
            value={text}
            maxLength={200}
            onValueChange={setText}
          />
          <span className="workspace-search-count" role="status" title={resultCount}>
            {resultCount}
          </span>
        </div>
        <div key={term} className="collection-scroll" ref={setScrollRoot}>
          {term === search && scrollRoot && (!search || !results.isPending) ? (
            <SearchCardActions.Provider
              value={{
                followLink,
                openAsset,
                openWorkflow: (workflow, target) => {
                  if (trigger.current && closeForSelection('preview'))
                    openWorkflow(workflow, trigger.current, target);
                },
                openWork: (work, target) => {
                  if (trigger.current && closeForSelection('preview'))
                    openWork(work, trigger.current, target);
                },
              }}
            >
              {search ? (
                <>
                  {firstPage?.hasPublicWorkflows && (
                    <Button asChild size="small" className="workspace-search-catalog-link">
                      <Link to={'/?' + catalogLink.toString()} onClick={followLink}>
                        {t('workspaceSearch.browseWorkflows')}
                      </Link>
                    </Button>
                  )}
                  <MediaMasonry
                    {...feed}
                    items={items}
                    render={SearchCard}
                    scrollRoot={scrollRoot}
                    rowColumns={columns}
                    itemHeightEstimate={144}
                    resetKey={search}
                    label={title}
                    loadingLabel={t('common.loading')}
                  />
                  <CollectionStatus
                    pending={false}
                    empty={!items.length}
                    error={results.error}
                    label={t('workspaceSearch.noMatches')}
                    retry={results.isFetchNextPageError ? feed.loadMore : results.refetch}
                  />
                </>
              ) : (
                <RecentSearchCards columns={columns} scrollRoot={scrollRoot} />
              )}
            </SearchCardActions.Provider>
          ) : (
            <p className="inline-status" role="status">
              {t('common.loading')}
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog.Root>
  );
}
