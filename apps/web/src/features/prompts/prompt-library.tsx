import { useContext, useDeferredValue, useRef, useState } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import {
  ColumnsIcon,
  Cross2Icon,
  OpenInNewWindowIcon,
  PlusIcon,
  ReaderIcon,
  MixerHorizontalIcon,
} from '@radix-ui/react-icons';
import {
  Button,
  Dialog,
  DialogContent,
  DialogClose,
  DialogPresence,
  Popover,
  VisuallyHidden,
  Field,
  IconButton,
  SearchField,
  Select,
  Tabs,
  TabsList,
} from '@comfyshop/ui';
import {
  MasonryDensityContext,
  isMasonryDensity,
  masonryDensityLevels,
} from '@comfyshop/media/density';
import type { PromptPreset } from '@comfyshop/api-client';
import type { XYPosition } from '@xyflow/react';
import { readMasonryDensity, rememberDisplayPreference } from '../../app/display-preferences';
import { t } from '../../app/i18n';
import { useWorkspace } from '../../app/use-workspace';
import { CollectionStatus } from '../../components/collection-status';
import { collectionFeed } from '../../components/use-collection-navigation';
import { DeleteButton } from '../../components/delete-button';
import { useNotify } from '../../components/notify';
import { useAction } from '../../components/use-action';
import { useDialogFocus } from '../../components/use-dialog-focus';
import { copyText } from '../../data/clipboard';
import { EditorWindowActions } from '../media-editor/editor-loading';
import { PromptGrid } from './prompt-card';
import { PromptPresetForm } from './prompt-preset-form';
import { PromptPreview } from './prompt-preview';
import { promptVariables, type PromptPlacement } from './prompt-template';
import { usePromptLibrary } from './use-prompt-library';
import { usePromptWindow } from './use-prompt-window';

const sources = ['mine', 'official', 'recent', 'favorites'] as const;
type Source = (typeof sources)[number];
type Target = {
  canvas?: boolean;
  onApply: (content: string, placement: PromptPlacement, title: string, drop?: XYPosition) => void;
};
type Detail = { trigger: HTMLElement } & (
  | { kind: 'preview'; items: PromptPreset[]; drop?: XYPosition }
  | { kind: 'delete'; preset: PromptPreset }
  | { kind: 'edit' | 'duplicate' | 'create'; preset?: PromptPreset }
);

export function PromptLibraryButton({
  disabled,
  restoreFocus,
  ...target
}: Target & { disabled?: boolean; restoreFocus?: () => void }) {
  const { state, workspaceScope } = useWorkspace();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = usePromptWindow(trigger);
  if (!state.userId || workspaceScope?.kind === 'shared') return null;
  return (
    <Dialog.Root
      open={panel.open}
      modal={!panel.docked}
      onOpenChange={(next) => {
        if (next) panel.openLibrary();
        else panel.close();
      }}
    >
      <Dialog.Trigger asChild>
        <IconButton
          ref={trigger}
          data-prompt-library-trigger=""
          label={t('prompts.library')}
          disabled={disabled}
        >
          <ReaderIcon />
        </IconButton>
      </Dialog.Trigger>
      <DialogPresence>
        {panel.open && (
          <PromptLibrary
            {...target}
            key={workspaceScope?.id ?? state.userId}
            panel={panel}
            restoreFocus={restoreFocus}
          />
        )}
      </DialogPresence>
    </Dialog.Root>
  );
}

function PromptLibrary({
  canvas,
  onApply,
  panel,
  restoreFocus,
}: Target & {
  panel: ReturnType<typeof usePromptWindow>;
  restoreFocus?: () => void;
}) {
  const { api, queryKey, refresh, canManageWorkspace, canEditWorkspace, workspaceTeam } =
    usePromptLibrary();
  const queries = useQueryClient();
  const notify = useNotify();
  const { titleRef, focusProps } = useDialogFocus();
  const [source, setSource] = useState<Source>('official');
  const [keyword, setKeyword] = useState('');
  const [category, setCategory] = useState('');
  const [detail, setDetail] = useState<Detail>();
  const [selected, setSelected] = useState<PromptPreset[]>([]);
  const [fullscreen, setFullscreen] = useState(
    () => document.documentElement.dataset.workflowFullscreen === 'on',
  );
  const { docked, mobile, host } = panel;
  const compact = mobile || docked;
  const switching = useRef(false);
  const applied = useRef(false);
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  const [anchor, setAnchor] = useState<{ key: string; id?: string }>();
  const defaultDensity = useContext(MasonryDensityContext);
  const [density, setDensity] = useState(() =>
    readMasonryDensity('promptLibraryDensity', defaultDensity),
  );
  const action = useAction(undefined, source);
  const search = useDeferredValue(keyword.trim());
  const filters = { source, search, category };
  const filterKey = JSON.stringify(filters);
  const query = useInfiniteQuery({
    queryKey: [...queryKey, filters],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => api.prompts({ ...filters, cursor: pageParam }, signal),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    refetchOnMount: 'always',
  });
  const feed = collectionFeed(query);
  const categories = query.data?.pages[0].categories ?? [];
  function toggleDock() {
    const root = scrollRoot;
    const top = root?.getBoundingClientRect().top ?? 0;
    const first = root?.scrollTop
      ? Array.from(root.querySelectorAll<HTMLElement>('[data-prompt-id]')).find(
          (card) => card.getBoundingClientRect().bottom > top,
        )
      : undefined;
    setAnchor({ key: filterKey, id: first?.dataset.promptId });
    switching.current = true;
    panel.toggleDock();
  }
  function switchSource(next: Source) {
    setSource(next);
    setCategory('');
    setKeyword('');
    action.clearError();
  }
  function restoreDetail() {
    if (applied.current && restoreFocus) {
      applied.current = false;
      restoreFocus();
      return;
    }
    (detail?.trigger.isConnected ? detail.trigger : titleRef.current)?.focus({
      preventScroll: true,
    });
  }
  function apply(
    presets: PromptPreset[],
    text: string,
    placement: PromptPlacement,
    drop?: XYPosition,
  ) {
    if (applied.current) return;
    onApply(text, placement, presets.map((item) => item.name).join(' · '), drop);
    if (docked) {
      // 预览的焦点锁解除后再回到原字段，直接插入则立刻返回。
      if (detail && restoreFocus) applied.current = true;
      else restoreFocus?.();
      setDetail(undefined);
    } else {
      applied.current = true;
      panel.close();
    }
    void api.usePrompts(presets.map((item) => item.id)).then(
      () => queries.invalidateQueries({ queryKey }),
      () => notify(t('prompts.usageFailed')),
    );
  }
  function applyCard(item: PromptPreset, trigger: HTMLElement, drop?: XYPosition) {
    if (promptVariables(item.content).length) {
      setDetail({ kind: 'preview', items: [item], trigger, drop });
    } else {
      void action.run(() => Promise.resolve(apply([item], item.content, 'insert', drop)));
    }
  }
  function toggle(item: PromptPreset) {
    setSelected((current) =>
      current.some((entry) => entry.id === item.id)
        ? current.filter((entry) => entry.id !== item.id)
        : [...current, item],
    );
  }
  const title = t('prompts.library');
  const body = (
    <>
      <Tabs.Root
        value={source}
        className="dialog-tabs"
        onValueChange={(value) => {
          const next = sources.find((key) => key === value);
          if (next) switchSource(next);
        }}
      >
        <header className="prompt-library-header">
          <VisuallyHidden.Root asChild>
            <Dialog.Title ref={titleRef} tabIndex={-1}>
              {title}
            </Dialog.Title>
          </VisuallyHidden.Root>
          <TabsList aria-label={title}>
            {sources.map((key) => {
              const label = key === 'mine' && workspaceTeam ? 'team' : key;
              const name = t(`prompts.${label}`);
              const short = label === 'team' ? 'common.team' : (`prompts.short.${label}` as const);
              return (
                <Tabs.Trigger key={key} value={key} asChild>
                  <Button variant="ghost" aria-label={name}>
                    {compact ? t(short) : name}
                  </Button>
                </Tabs.Trigger>
              );
            })}
          </TabsList>
          <div className="prompt-library-tools">
            <SearchField
              aria-label={t('prompts.search')}
              placeholder={t('prompts.search')}
              clearLabel={t('app.clearSearch')}
              maxLength={80}
              value={keyword}
              onValueChange={setKeyword}
            />
            <Popover.Root>
              <Popover.Trigger asChild>
                <IconButton
                  label={t('prompts.filters')}
                  aria-pressed={!!category || density !== defaultDensity}
                >
                  <MixerHorizontalIcon />
                </IconButton>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content
                  className="ui-menu prompt-view-options"
                  align="end"
                  sideOffset={6}
                  collisionPadding={8}
                  aria-label={t('prompts.filters')}
                >
                  <Field label={t('common.category')}>
                    <Select
                      label={t('common.category')}
                      value={category ? 'category:' + category : 'all'}
                      onValueChange={(value) => setCategory(value === 'all' ? '' : value.slice(9))}
                      options={[
                        { value: 'all', label: t('catalogPage.allCategories') },
                        ...categories.map((name) => ({ value: 'category:' + name, label: name })),
                      ]}
                    />
                  </Field>
                  <Field label={t('prompts.density')}>
                    <Select
                      label={t('prompts.density')}
                      value={density}
                      onValueChange={(value) => {
                        if (!isMasonryDensity(value)) return;
                        setDensity(value);
                        rememberDisplayPreference('promptLibraryDensity', value);
                      }}
                      options={masonryDensityLevels.map((value) => ({
                        value,
                        label: t(`app.masonryDensity.${value}`),
                      }))}
                    />
                  </Field>
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
            {canEditWorkspace && (
              <IconButton
                label={t('prompts.create')}
                onClick={(event) => setDetail({ kind: 'create', trigger: event.currentTarget })}
              >
                <PlusIcon />
              </IconButton>
            )}
          </div>
          <div className="workflow-window-actions">
            {!mobile && (
              <IconButton
                size="small"
                label={t(docked ? 'prompts.toDialog' : 'prompts.toSidebar')}
                onClick={toggleDock}
              >
                {docked ? <OpenInNewWindowIcon /> : <ColumnsIcon />}
              </IconButton>
            )}
            {compact ? (
              <DialogClose size={mobile ? 'normal' : 'small'} label={t('common.close')} />
            ) : (
              <EditorWindowActions
                fullscreen={fullscreen}
                setFullscreen={setFullscreen}
                close={panel.close}
              />
            )}
          </div>
        </header>
        {category && (
          <div className="prompt-library-filter">
            <Button
              variant="secondary"
              size="small"
              aria-label={t('workspaceResults.clearFilters')}
              onClick={() => setCategory('')}
            >
              <span>{category}</span>
              <Cross2Icon />
            </Button>
          </div>
        )}
        {action.error && (
          <div className="form-error" role="alert">
            {action.error}
          </div>
        )}
        <Tabs.Content
          key={filterKey}
          value={source}
          className="collection-scroll"
          ref={setScrollRoot}
        >
          <MasonryDensityContext.Provider value={density}>
            {scrollRoot && (
              <PromptGrid
                feed={{
                  ...feed,
                  scrollRoot,
                  resetKey: filterKey,
                  initialItemId: anchor?.key === filterKey ? anchor.id : undefined,
                  label: title,
                  loadingLabel: t('common.loading'),
                  columns: compact && density === '1' ? 1 : undefined,
                }}
                canvas={canvas}
                busy={action.busy}
                canEdit={canEditWorkspace}
                canManage={canManageWorkspace}
                selected={selected}
                onSelect={toggle}
                onPreview={(item, trigger) =>
                  setDetail({ kind: 'preview', items: [item], trigger })
                }
                onApply={applyCard}
                onDrag={
                  canvas && panel.startDrag
                    ? (event, item) => {
                        const trigger = event.currentTarget;
                        panel.startDrag?.(event, {
                          id: item.id,
                          place: (position) => applyCard(item, trigger, position),
                        });
                      }
                    : undefined
                }
                onFavorite={(item) =>
                  void action.run(async () => {
                    await api.favoritePrompt(item.id, !item.favorite);
                    await queries.invalidateQueries({ queryKey });
                  })
                }
                onAction={(item, kind, trigger) => {
                  if (kind === 'copy')
                    void copyText(item.content).then((ok) =>
                      notify(t(ok ? 'promptEditor.copied' : 'promptEditor.copyFailed')),
                    );
                  else setDetail({ kind, preset: item, trigger });
                }}
              />
            )}
          </MasonryDensityContext.Provider>
          <CollectionStatus
            pending={query.isPending}
            error={query.error}
            empty={!feed.items.length}
            retry={query.refetch}
            label={t(
              search || category
                ? 'prompts.noMatch'
                : source === 'recent'
                  ? 'prompts.noRecent'
                  : source === 'favorites'
                    ? 'workflowCollection.noFavoritesYet'
                    : 'prompts.empty',
            )}
          />
        </Tabs.Content>
        {selected.length > 0 && (
          <div className="prompt-combination">
            <div>
              {selected.map((item) => (
                <Button
                  key={item.id}
                  size="small"
                  aria-label={t('prompts.remove', item.name)}
                  onClick={() => toggle(item)}
                >
                  <span>{item.name}</span>
                  <Cross2Icon />
                </Button>
              ))}
            </div>
            <Button
              variant="primary"
              onClick={(event) =>
                setDetail({ kind: 'preview', items: selected, trigger: event.currentTarget })
              }
            >
              {t('prompts.combine', selected.length)}
            </Button>
          </div>
        )}
      </Tabs.Root>
      {detail &&
        (detail.kind === 'preview' ? (
          <PromptPreview
            items={detail.items}
            pages={detail.items.length === 1 ? query : undefined}
            canvas={canvas}
            restoreFocus={restoreDetail}
            onClose={() => setDetail(undefined)}
            onApply={(items, text, placement) => apply(items, text, placement, detail.drop)}
          />
        ) : detail.kind === 'delete' ? (
          <DeleteButton
            label={t('prompts.delete')}
            description={t('prompts.deleteConfirm', detail.preset.name)}
            standalone={{ onClose: () => setDetail(undefined), restoreFocus: restoreDetail }}
            onDelete={() => api.deletePrompt(detail.preset.id)}
            onDeleted={() => {
              setSelected((current) => current.filter((item) => item.id !== detail.preset.id));
              setCategory('');
              refresh();
            }}
          />
        ) : (
          <PromptPresetForm
            preset={detail.preset}
            copy={detail.kind === 'duplicate'}
            restoreFocus={restoreDetail}
            onClose={() => setDetail(undefined)}
            onSaved={(saved) => {
              setSelected((current) =>
                current.map((item) => (item.id === saved.id ? saved : item)),
              );
              switchSource('mine');
            }}
          />
        ))}
    </>
  );
  const windowProps = {
    ...focusProps,
    'aria-describedby': undefined,
    onCloseAutoFocus(event: Event) {
      if (switching.current) {
        event.preventDefault();
        switching.current = false;
      } else if (applied.current && restoreFocus) {
        event.preventDefault();
        restoreFocus();
      }
    },
    onKeyDown: (event: React.KeyboardEvent) => event.stopPropagation(),
  };
  if (docked) {
    return (
      host && (
        <Dialog.Portal container={host}>
          <Dialog.Content
            {...windowProps}
            role="region"
            className="prompt-library prompt-library-sidebar"
            onInteractOutside={(event) => {
              const other =
                event.target instanceof Element &&
                event.target.closest('[data-prompt-library-trigger]');
              if (!other) event.preventDefault();
            }}
          >
            {body}
          </Dialog.Content>
        </Dialog.Portal>
      )
    );
  }
  return (
    <DialogContent
      {...windowProps}
      className="workflow-dialog prompt-library"
      data-fullscreen={(!mobile && fullscreen) || undefined}
      onEscapeKeyDown={(event) => {
        if (fullscreen && !mobile) {
          event.preventDefault();
          setFullscreen(false);
        }
      }}
    >
      {body}
    </DialogContent>
  );
}
