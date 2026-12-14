import { useState } from 'react';
import { Button, SearchField } from '@comfyshop/ui';
import type { Artifact, Execution, Media } from '@comfyshop/api-client';
import { t } from '../../../app/i18n';
import { useExecutions } from '../../../app/use-workspace';
import { executionCard } from '../../../components/execution-collection';
import { useArtifactPages } from '../../../components/artifact-collection';
import { MediaGrid, MediaCollection } from '../../../components/media-grid';
import { recipeName } from './recipe';

import type { Reference } from './use-studio';

export type Shot = { id: string; title: string; media: Media; ref: Reference };
const art = import.meta.glob<string>('../../../assets/studio/*.webp', {
  eager: true,
  import: 'default',
});
const names = [
  'portrait',
  'front',
  'side',
  'back',
  'views',
  'costume',
  'neutral',
  'smile',
  'laugh',
  'surprise',
  'relief',
  'doubt',
  'anger',
  'fear',
  'argue',
  'lost',
  'tear',
  'think',
  'resolve',
] as const;
export const examples = (['mei', 'lu', 'snow', 'moss'] as const).map((key) => {
  const name = t(`tv.studio.${key}`);
  const shots = names.map((n, i): Shot => {
    const id = key + '-' + n;
    const src = art['../../../assets/studio/' + id + '.webp'];
    const [width, height] =
      i === 0
        ? [1024, 1536]
        : i < 4
          ? [896, 1600]
          : i === 4
            ? [2704, 1600]
            : i === 5
              ? [1536, 1536]
              : [1024, 1024];
    const title = t(`tv.studio.${n}`);
    return {
      id,
      title,
      media: {
        src,
        width,
        height,
        kind: 'image',
        thumbnail: { src, sizes: [Math.max(width, height)] },
        video: null,
        videoPreview: null,
        filename: null,
        durationMs: null,
        waveform: null,
      },
      ref: { id, src, label: name + ' · ' + title, official: true },
    };
  });
  return { id: key, name, shots, detail: t(`tv.studio.${key}Info`) };
});

export function Official({ select }: { select: (role: (typeof examples)[number]) => void }) {
  const [query, search] = useState('');
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const items = examples.filter((r) =>
    (r.name + r.detail).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  return (
    <>
      <SearchField
        aria-label={t('tv.studioSearch')}
        placeholder={t('tv.studioSearch')}
        clearLabel={t('app.clearSearch')}
        value={query}
        onValueChange={search}
      />
      <div ref={setRoot} className="tv-studio-scroll">
        {root && (
          <MediaGrid
            label={t('tv.studioOfficial')}
            items={items}
            scrollRoot={root}
            resetKey={'official:' + query}
            fillSparse
            view={(r) => ({
              label: r.name,
              title: r.name,
              detail: r.detail,
              media: r.shots[0].media,
            })}
            onOpen={select}
          />
        )}
        {!items.length && <p className="form-hint">{t('assetLibrary.noMatches')}</p>}
      </div>
    </>
  );
}

export function History({ open }: { open: (run: Execution) => void }) {
  const query = useExecutions(undefined, undefined, undefined, { workflow_name: recipeName });
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  return (
    <div ref={setRoot} className="tv-studio-scroll">
      {root && (
        <MediaCollection
          query={query}
          label={t('tv.studioMine')}
          resetKey="studio-history"
          scrollRoot={root}
          emptyLabel={t('executionCollection.noResultsYet')}
          view={executionCard(true)}
          onOpen={open}
        />
      )}
    </div>
  );
}

function shot(a: Artifact): Shot {
  const title = a.outputNodeTitle || a.filename;
  return {
    title,
    id: a.id,
    media: a.media,
    ref: { id: a.id, label: title, src: a.media.src, artifact: a.id },
  };
}

export function useRoleResults(run?: Execution) {
  const query = useArtifactPages({ executionId: run?.id });
  const artifacts = query.data?.pages.flatMap((page) => page.items);
  const preview = artifacts?.find((a) => a.outputNodeId === 'save-01-portrait')?.media.src;
  const shots =
    !query.hasNextPage &&
    !query.isError &&
    artifacts
      ?.filter((a) => a.media.kind === 'image')
      .sort((a, b) => a.outputNodeId.localeCompare(b.outputNodeId))
      .map(shot);
  return { query, preview, group: shots && shots.length > 1 ? shots : undefined };
}

export function Details({
  run,
  select,
  query,
}: {
  run: Execution;
  select: (s: Shot) => void;
  query: ReturnType<typeof useArtifactPages>;
}) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  return (
    <div className="tv-studio-scroll" ref={setRoot}>
      {root && (
        <MediaCollection
          query={query}
          label={t('artifactCollection.outputs')}
          resetKey={run.id}
          scrollRoot={root}
          emptyLabel={t('artifactCollection.noOutputsYet')}
          view={(a) => ({
            media: a.media,
            title: shot(a).title,
            label: shot(a).title,
            disabled: a.media.kind !== 'image',
          })}
          onOpen={(a) => select(shot(a))}
        />
      )}
    </div>
  );
}

export function Sheet({
  role,
  selected,
  select,
}: {
  role: (typeof examples)[number];
  selected: Shot;
  select: (s: Shot) => void;
}) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [section, setSection] = useState<'views' | 'face' | 'clothes'>('views');
  const items =
    section === 'views'
      ? role.shots.slice(0, 5)
      : section === 'face'
        ? role.shots.slice(6)
        : role.shots.slice(5, 6);
  return (
    <>
      <div className="tv-studio-row">
        {(['views', 'face', 'clothes'] as const).map((k) => (
          <Button
            key={k}
            size="small"
            aria-pressed={section === k}
            variant={k === section ? 'secondary' : 'ghost'}
            onClick={() => {
              setSection(k);
              select(role.shots[k === 'views' ? 4 : k === 'face' ? 6 : 5]);
            }}
          >
            {t(`tv.studio.${k}`)}
          </Button>
        ))}
      </div>
      <div className="tv-studio-scroll" ref={setRoot}>
        {root && (
          <MediaGrid
            scrollRoot={root}
            items={items}
            label={role.name}
            resetKey={role.id + section}
            view={(s) => ({
              media: s.media,
              label: s.title,
              title: s.title,
              pressed: selected.id === s.id,
            })}
            onOpen={select}
          />
        )}
      </div>
    </>
  );
}
