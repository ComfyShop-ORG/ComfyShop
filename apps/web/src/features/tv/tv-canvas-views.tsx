import { useRef, useState } from 'react';
import {
  AspectRatioIcon,
  CheckIcon,
  Cross2Icon,
  DotsHorizontalIcon,
  PlusIcon,
} from '@radix-ui/react-icons';
import { Button, DropdownMenu, IconButton, Input, Popover } from '@comfyshop/ui';
import type { TvGraph } from '@comfyshop/api-client';
import { useReactFlow, useStore, useStoreApi } from '@xyflow/react';
import { t } from '../../app/i18n';
import { useNotify } from '../../components/notify';
import { focusTextEnd } from '../../components/focus-text-end';
import { createRequestId } from '../../data/request-id';
import { clampPoint } from './tv-graph';
import type { useTvDocument } from './use-tv-document';

import { ListItem, ListPresence, m } from '../../motion';

type SavedViews = TvGraph['savedViews'];
type SavedView = SavedViews[number];
const maxSavedViews = 100;

export function TvCanvasViews({
  document,
  editable,
  duration,
}: {
  document: ReturnType<typeof useTvDocument>;
  editable: boolean;
  duration: number;
}) {
  const flow = useReactFlow();
  const store = useStoreApi();
  const notify = useNotify();
  const views = document.document?.graph.savedViews ?? [];
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<{ id: string; name: string }>();
  const list = useRef<HTMLUListElement>(null);
  const focusAfterRename = useRef<string | undefined>(undefined);
  const currentId = useStore(({ width, height, transform: [x, y, zoom] }) =>
    open
      ? views.find(
          (view) =>
            Math.abs(view.zoom - zoom) < 0.000001 &&
            Math.abs(x + view.x * zoom - width / 2) < 0.5 &&
            Math.abs(y + view.y * zoom - height / 2) < 0.5,
        )?.id
      : undefined,
  );

  if (!editable && !views.length) return null;
  const atLimit = views.length >= maxSavedViews;
  const label = t('tv.canvasViews');

  function changeViews(update: (previous: SavedViews) => SavedViews) {
    document.changeGraph((graph) => {
      const savedViews = update(graph.savedViews);
      return savedViews === graph.savedViews ? graph : { ...graph, savedViews };
    }, false);
  }

  function toggle(next: boolean) {
    setOpen(next);
    if (!next) setEditing(undefined);
  }

  function saveView() {
    const {
      width,
      height,
      transform: [x, y, zoom],
    } = store.getState();
    const point = clampPoint({ x: (width / 2 - x) / zoom, y: (height / 2 - y) / zoom });
    changeViews((previous) => {
      if (previous.length >= maxSavedViews) return previous;
      const names = new Set(previous.map((view) => view.name));
      let number = 1;
      while (names.has(t('tv.defaultViewName', number))) number += 1;
      return [
        { ...point, zoom, id: createRequestId(), name: t('tv.defaultViewName', number) },
        ...previous,
      ];
    });
    list.current?.scrollTo({ top: 0 });
  }

  function finishRename() {
    focusAfterRename.current = editing?.id;
    setEditing(undefined);
  }

  function deleteView(view: SavedView, index: number) {
    changeViews((previous) => previous.filter(({ id }) => id !== view.id));
    toggle(false);
    void document
      .flush()
      .then(() => {
        notify(t('tv.viewDeleted', view.name), {
          label: t('tv.undo'),
          run: async () => {
            changeViews((previous) => {
              if (previous.some(({ id }) => id === view.id)) return previous;
              if (previous.length >= maxSavedViews)
                throw new Error(t('tv.savedViewsLimit', maxSavedViews));
              return [...previous.slice(0, index), view, ...previous.slice(index)];
            });
            await document.flush();
          },
        });
      })
      .catch(() => undefined);
  }

  return (
    <Popover.Root open={open} onOpenChange={toggle}>
      <Popover.Trigger asChild>
        <IconButton label={label}>
          <AspectRatioIcon aria-hidden="true" />
        </IconButton>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="ui-menu tv-canvas-views-menu"
          aria-label={label}
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={8}
          onEscapeKeyDown={(event) => {
            if (event.isComposing || editing) event.preventDefault();
            if (editing && !event.isComposing) finishRename();
          }}
        >
          {editable && (
            <Button
              size="small"
              variant="ghost"
              className="tv-save-view"
              disabled={atLimit}
              onClick={saveView}
            >
              <PlusIcon aria-hidden="true" />
              {t('tv.saveCurrentView')}
            </Button>
          )}
          {editable && atLimit && (
            <p className="form-hint">{t('tv.savedViewsLimit', maxSavedViews)}</p>
          )}
          <m.ul
            layoutScroll
            className="tv-canvas-views-list"
            role="list"
            aria-label={label}
            ref={list}
          >
            <ListPresence>
              {views.map((view, index) => (
                <ListItem as="li" className="tv-canvas-view-row" key={view.id}>
                  {editable && editing?.id === view.id ? (
                    <form
                      className="tv-rename-view"
                      onSubmit={(event) => {
                        event.preventDefault();
                        const name = editing.name.trim();
                        if (!name) return;
                        if (name !== view.name)
                          changeViews((previous) =>
                            previous.map((item) =>
                              item.id === view.id ? { ...item, name } : item,
                            ),
                          );
                        finishRename();
                      }}
                    >
                      <Input
                        ref={focusTextEnd}
                        aria-label={t('tv.name')}
                        value={editing.name}
                        maxLength={80}
                        onChange={(event) => setEditing({ id: view.id, name: event.target.value })}
                      />
                      <IconButton
                        type="submit"
                        label={t('tv.saveViewName')}
                        disabled={!editing.name.trim()}
                      >
                        <CheckIcon aria-hidden="true" />
                      </IconButton>
                      <IconButton label={t('deleteButton.cancel')} onClick={finishRename}>
                        <Cross2Icon aria-hidden="true" />
                      </IconButton>
                    </form>
                  ) : (
                    <>
                      <Button
                        size="small"
                        variant="ghost"
                        className="tv-canvas-view"
                        title={view.name}
                        aria-current={currentId === view.id ? 'true' : undefined}
                        onClick={() => {
                          toggle(false);
                          if (currentId !== view.id)
                            void flow.setCenter(view.x, view.y, {
                              zoom: view.zoom,
                              duration,
                              interpolate: 'linear',
                            });
                        }}
                      >
                        <span className="tv-canvas-view-name">{view.name}</span>
                        {currentId === view.id && (
                          <CheckIcon className="tv-canvas-view-check" aria-hidden="true" />
                        )}
                      </Button>
                      {editable && (
                        <DropdownMenu.Root modal={false}>
                          <DropdownMenu.Trigger asChild>
                            <IconButton
                              className="tv-canvas-view-actions"
                              label={t('tv.savedViewActions', view.name)}
                              ref={(button) => {
                                if (!button || focusAfterRename.current !== view.id) return;
                                focusAfterRename.current = undefined;
                                button.focus({ preventScroll: true });
                              }}
                            >
                              <DotsHorizontalIcon aria-hidden="true" />
                            </IconButton>
                          </DropdownMenu.Trigger>
                          <DropdownMenu.Portal>
                            <DropdownMenu.Content
                              className="ui-menu"
                              align="end"
                              sideOffset={4}
                              collisionPadding={8}
                            >
                              <DropdownMenu.Item
                                className="ui-menu-item"
                                onSelect={() => setEditing({ id: view.id, name: view.name })}
                              >
                                {t('tv.renameView')}
                              </DropdownMenu.Item>
                              <DropdownMenu.Item
                                className="ui-menu-item"
                                onSelect={() => deleteView(view, index)}
                              >
                                {t('tv.deleteView')}
                              </DropdownMenu.Item>
                            </DropdownMenu.Content>
                          </DropdownMenu.Portal>
                        </DropdownMenu.Root>
                      )}
                    </>
                  )}
                </ListItem>
              ))}
            </ListPresence>
          </m.ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
