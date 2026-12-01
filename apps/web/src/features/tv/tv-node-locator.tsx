import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import {
  Cross2Icon,
  Crosshair2Icon,
  GridIcon,
  ListBulletIcon,
  PlayIcon,
} from '@radix-ui/react-icons';
import { MediaMasonry } from '@comfyshop/media';
import type { MediaRendererProps } from '@comfyshop/media';
import { size } from '@comfyshop/tokens';
import { Button, Collapsible, IconButton, SearchField, ToggleGroup } from '@comfyshop/ui';
import type { Media, TvNode } from '@comfyshop/api-client';
import { t } from '../../app/i18n';
import { cardThumbnail } from '../../data/card-thumbnail';
import type { TvCanvasData } from './tv-context';
import { kindIcons, materialFor, materialLabel } from './tv-graph';

const views = [
  { value: 'list', label: 'tv.nodeLocatorList', Icon: ListBulletIcon },
  { value: 'grid', label: 'tv.nodeLocatorGrid', Icon: GridIcon },
] as const;
type View = (typeof views)[number]['value'];

type LocatorEntry = {
  id: string;
  kind: TvNode['kind'];
  label: string;
  filename: string;
  media?: Media;
};
type LocatorItem = LocatorEntry & {
  view: View;
  selected: boolean;
  onLocate: (id: string) => void;
};

function LocatorCard({ data, index, width }: MediaRendererProps<LocatorItem>) {
  const { id, kind, label, media, view, selected, onLocate } = data;
  const thumbnail =
    media && cardThumbnail(media, view === 'list' ? parseFloat(size.control) : width);
  const Icon = kindIcons[kind];
  return (
    <Button
      variant="ghost"
      size="small"
      className="tv-locator-entry"
      aria-pressed={selected}
      title={label}
      onClick={() => onLocate(id)}
    >
      <span className="tv-locator-thumb" aria-hidden="true">
        {thumbnail && media ? (
          <img
            {...thumbnail}
            width={media.width ?? undefined}
            height={media.height ?? undefined}
            alt=""
            loading={index < 4 ? 'eager' : 'lazy'}
            decoding="async"
          />
        ) : (
          <Icon />
        )}
        {kind === 'video' && thumbnail && (
          <span className="tv-locator-play">
            <PlayIcon />
          </span>
        )}
      </span>
      <span className="tv-locator-entry-label">{label}</span>
      {view === 'list' && <Crosshair2Icon className="tv-locator-target" aria-hidden="true" />}
    </Button>
  );
}

export function TvNodeLocator({
  data,
  nodes,
  selected,
  open,
  mobile,
  overlayHeight,
  panelRef,
  onLocate,
  onClose,
}: {
  data: TvCanvasData;
  nodes: TvNode[];
  selected: ReadonlySet<string>;
  open: boolean;
  mobile: boolean;
  overlayHeight: number;
  panelRef: RefObject<HTMLDivElement | null>;
  onLocate: (id: string) => void;
  onClose: () => void;
}) {
  const [view, setView] = useState<View>('list');
  const [search, setSearch] = useState('');
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const entries = useMemo<LocatorEntry[]>(() => {
    if (!open) return [];
    return nodes.map((node) => {
      const material = materialFor(node, data);
      const item = material && 'item' in material ? material.item : undefined;
      return {
        id: node.id,
        kind: node.kind,
        label: materialLabel(node, material),
        filename: item?.filename ?? '',
        media: item?.media,
      };
    });
  }, [nodes, data, open]);
  const query = search.trim().toLocaleLowerCase();
  const matches = query
    ? entries.filter(({ label, filename }) =>
        [label, filename].some((name) => name.toLocaleLowerCase().includes(query)),
      )
    : entries;
  const label = t('tv.nodeLocator');

  useLayoutEffect(() => {
    if (open) (mobile ? heading.current : searchInput.current)?.focus({ preventScroll: true });
  }, [open, mobile]);

  return (
    <Collapsible.Content
      ref={panelRef}
      className="tv-locator"
      role="region"
      aria-label={label}
      data-view={view}
      style={{
        height: `max(0px, calc(var(--ui-viewport-height) - ${overlayHeight}px - 2 * var(--tv-overlay-gap)))`,
      }}
    >
      <header className="tv-locator-header">
        <h2 ref={heading} tabIndex={-1}>
          {label}
        </h2>
        <ToggleGroup.Root
          type="single"
          value={view}
          aria-label={t('tv.view')}
          className="tv-locator-views"
          onValueChange={(next) => {
            if (next === 'list' || next === 'grid') {
              scrollRoot?.scrollTo({ top: 0 });
              setView(next);
            }
          }}
        >
          {views.map(({ value, label, Icon }) => (
            <ToggleGroup.Item key={value} value={value} asChild>
              <IconButton label={t(label)}>
                <Icon aria-hidden="true" />
              </IconButton>
            </ToggleGroup.Item>
          ))}
        </ToggleGroup.Root>
        <IconButton label={t('common.close')} onClick={onClose}>
          <Cross2Icon aria-hidden="true" />
        </IconButton>
      </header>
      <SearchField
        ref={searchInput}
        aria-label={t('tv.nodeLocatorSearch')}
        placeholder={t('tv.nodeLocatorSearch')}
        clearLabel={t('app.clearSearch')}
        value={search}
        onValueChange={(value) => {
          scrollRoot?.scrollTo({ top: 0 });
          setSearch(value);
        }}
      />
      <div className="tv-locator-scroll" ref={setScrollRoot}>
        {matches.length === 0 ? (
          <p role="status" className="tv-locator-empty">
            {t(nodes.length ? 'tv.nodeLocatorNoMatches' : 'tv.nodeLocatorEmpty')}
          </p>
        ) : (
          scrollRoot && (
            <MediaMasonry
              items={matches.map((entry) => ({
                ...entry,
                view,
                selected: selected.has(entry.id),
                onLocate,
              }))}
              render={LocatorCard}
              columns={view === 'list' ? 1 : 3}
              itemHeightEstimate={view === 'list' ? 48 : 128}
              resetKey={`${data.id}:${view}:${query}`}
              label={label}
              scrollRoot={scrollRoot}
            />
          )
        )}
      </div>
      <footer className="tv-locator-footer">
        <span className="tv-node-count">{t('tv.nodeLocatorCount', nodes.length)}</span>
      </footer>
    </Collapsible.Content>
  );
}
