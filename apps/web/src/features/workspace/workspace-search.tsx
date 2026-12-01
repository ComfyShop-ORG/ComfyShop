import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as DialogKeyboardEvent, MouseEventHandler } from 'react';
import { useNavigate } from 'react-router';
import { MagnifyingGlassIcon } from '@radix-ui/react-icons';
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  SearchField,
  VisuallyHidden,
} from '@comfyshop/ui';
import type { Asset, ProjectListItem, TvSummary, Workflow } from '@comfyshop/api-client';
import { MediaMasonry } from '@comfyshop/media';
import type { MediaRendererProps } from '@comfyshop/media';
import { layout } from '@comfyshop/tokens';
import { t } from '../../app/i18n';
import { useMediaQuery } from '../../app/use-media-query';
import { useWorkflowPages, useWorkspace } from '../../app/use-workspace';
import { workspacePath } from '../../app/workspace-scope';
import { CardActions } from '../../components/card-actions';
import { CollectionStatus } from '../../components/collection-status';
import { WorkflowCard } from '../../components/media-cards';
import { MediaGridCard } from '../../components/media-grid';
import { collectionFeed } from '../../components/use-collection-navigation';
import { ProjectCard, TvCard } from '../../components/workspace-record-list';
import { assetCardView } from '../assets/asset-library-collection';
import { useLibraryAssets } from '../assets/asset-queries';
import { useProjectPages } from '../projects/project-queries';
import { useTvPages } from '../tv/tv-queries';

type SearchMatch = { id: string; name: string } & (
  | { kind: 'project'; item: ProjectListItem }
  | { kind: 'tv'; item: TvSummary }
  | { kind: 'workflow'; item: Workflow }
  | { kind: 'asset'; item: Asset }
);

const recentSections = [
  { kind: 'workflow', label: t('app.workflows') },
  { kind: 'project', label: t('projects.title') },
  { kind: 'tv', label: t('tv.canvas') },
  { kind: 'asset', label: t('assetLibrary.title') },
] as const;

const SearchCardActions = createContext<{
  followLink: MouseEventHandler<HTMLAnchorElement>;
  openAsset: (asset: Asset) => void;
} | null>(null);

function SearchCard({ data, index, width }: MediaRendererProps<SearchMatch>) {
  const { followLink, openAsset } = useContext(SearchCardActions)!;
  if (data.kind === 'project')
    return (
      <ProjectCard data={data.item} index={index} width={width} onClick={followLink} compact />
    );
  if (data.kind === 'tv')
    return <TvCard data={data.item} index={index} width={width} onClick={followLink} compact />;
  if (data.kind === 'workflow')
    return <WorkflowCard data={data.item} index={index} width={width} compact />;
  return (
    <MediaGridCard
      id={data.item.id}
      card={assetCardView(data.item)}
      index={index}
      width={width}
      onOpen={() => openAsset(data.item)}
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
        const recent = items
          .filter((item) => item.kind === kind)
          .slice(0, Math.min(columns, layout.columnsDesktop));
        return (
          recent.length > 0 && (
            <section
              key={kind}
              className="workspace-search-section"
              style={{ gridColumn: `span ${recent.length}` }}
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

function nameRank(name: string, term: string) {
  const normalized = name.toLowerCase();
  if (normalized === term) return 0;
  return normalized.startsWith(term) ? 1 : 2;
}

function WorkspaceSearchCards({
  search,
  scrollRoot,
}: {
  search: string;
  scrollRoot: HTMLDivElement;
}) {
  const [order, setOrder] = useState<string[]>([]);
  const narrow = useMediaQuery('(max-width: 440px)');
  const compact = useMediaQuery('(max-width: 600px)');
  const columns = narrow
    ? layout.columnsSmall
    : compact
      ? layout.columnsMedium
      : layout.columnsLarge;
  // 各接口保留原有的名称长度限制，较长的文件名仍可从资产库查找。
  const length = [...search].length;
  const includeRecords = length <= 80;
  const filters =
    length <= 120 ? { search, category: 'all' as const, sort: 'updated' as const } : null;
  const projects = useProjectPages({ search, enabled: includeRecords });
  const tvs = useTvPages(search, false, includeRecords);
  const owned = useWorkflowPages(filters ? { ...filters, scope: 'mine' } : undefined).pages;
  const favorites = useWorkflowPages(
    filters ? { ...filters, scope: 'favorites' } : undefined,
  ).pages;
  const { query: assets } = useLibraryAssets({ search });
  const queries = [
    ...(includeRecords ? [projects, tvs] : []),
    ...(filters ? [owned, favorites] : []),
    assets,
  ];
  if (queries.some((query) => query.isPending))
    return (
      <p className="inline-status" role="status">
        {t('common.loading')}
      </p>
    );

  // 同时属于空间和收藏的工作流按空间版本打开。
  const workflows = new Map(
    [...collectionFeed(favorites).items, ...collectionFeed(owned).items].map((item) => [
      item.id,
      item,
    ]),
  );
  const matches: SearchMatch[] = [
    ...collectionFeed(projects).items.map<SearchMatch>((item) => ({
      id: `project:${item.id}`,
      name: item.name,
      kind: 'project',
      item,
    })),
    ...collectionFeed(tvs).items.map<SearchMatch>((item) => ({
      id: `tv:${item.id}`,
      name: item.name,
      kind: 'tv',
      item,
    })),
    ...Array.from(workflows.values())
      .sort((a, b) => b.updated - a.updated)
      .map<SearchMatch>((item) => ({
        id: `workflow:${item.id}`,
        name: item.name,
        kind: 'workflow',
        item,
      })),
    ...collectionFeed(assets).items.map<SearchMatch>((item) => ({
      id: `asset:${item.id}`,
      name: item.filename,
      kind: 'asset',
      item,
    })),
  ];

  let items = matches;
  if (search) {
    const term = search.toLowerCase();
    matches.sort((left, right) => nameRank(left.name, term) - nameRank(right.name, term));
    const byId = new Map(matches.map((match) => [match.id, match]));
    // 追加不同资源的下一页时，已展示的卡片留在原有位置。
    const next = Array.from(new Set([...order.filter((id) => byId.has(id)), ...byId.keys()]));
    if (next.length !== order.length || next.some((id, index) => id !== order[index]))
      setOrder(next);
    items = next.map((id) => byId.get(id)!);
  }

  const failed = queries.filter((query) => query.error);
  const more = queries.filter((query) => query.hasNextPage && !query.error);
  return (
    <>
      {search ? (
        <MediaMasonry
          items={items}
          render={SearchCard}
          scrollRoot={scrollRoot}
          columns={columns}
          itemHeightEstimate={120}
          resetKey={search}
          label={t('workspaceSearch.title')}
          loadingLabel={t('common.loading')}
          loading={queries.some((query) => query.isFetchingNextPage)}
          hasNextPage={more.length > 0}
          loadMore={() =>
            Promise.all(more.map((query) => query.fetchNextPage({ cancelRefetch: false })))
          }
        />
      ) : (
        <RecentCards items={items} columns={columns} scrollRoot={scrollRoot} />
      )}
      <CollectionStatus
        pending={false}
        empty={!items.length}
        error={failed[0]?.error ?? null}
        label={t(search ? 'workspaceSearch.noMatches' : 'workspaceSearch.empty')}
        retry={() =>
          Promise.all(
            failed.map((query) =>
              query.isFetchNextPageError
                ? query.fetchNextPage({ cancelRefetch: false })
                : query.refetch({ cancelRefetch: false }),
            ),
          )
        }
      />
    </>
  );
}

export function WorkspaceSearch({
  openWorkflow,
}: {
  openWorkflow: (workflow: Workflow, source: HTMLElement) => void;
}) {
  const { workspaceScope, workspaceTeam } = useWorkspace();
  const cardActions = useContext(CardActions);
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
  const spaceName = workspaceTeam?.name ?? t('workspaceSearch.personal');

  function changeOpen(next: boolean) {
    if (next) {
      chosen.current = null;
      setText('');
      setSearch('');
    }
    setOpen(next);
  }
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
  }, []);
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
  function openAsset(asset: Asset) {
    if (!closeForSelection('preview')) return;
    void navigate(
      `${workspacePath(workspaceScope, 'assets')}?${new URLSearchParams({ asset: asset.id })}`,
    );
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
          <Dialog.Description>{spaceName}</Dialog.Description>
        </VisuallyHidden.Root>
        <div className="workspace-search-toolbar">
          <DialogClose label={t('common.close')} />
          <SearchField
            ref={input}
            aria-label={title}
            placeholder={t('workspaceSearch.placeholder', spaceName)}
            clearLabel={t('app.clearSearch')}
            value={text}
            maxLength={200}
            onValueChange={setText}
          />
        </div>
        <div key={term} className="collection-scroll" ref={setScrollRoot}>
          {term === search && scrollRoot ? (
            <CardActions.Provider
              value={{
                ...cardActions,
                openWorkflow: (workflow) => {
                  if (trigger.current && closeForSelection('preview'))
                    openWorkflow(workflow, trigger.current);
                },
              }}
            >
              <SearchCardActions.Provider value={{ followLink, openAsset }}>
                <WorkspaceSearchCards search={search} scrollRoot={scrollRoot} />
              </SearchCardActions.Provider>
            </CardActions.Provider>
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
