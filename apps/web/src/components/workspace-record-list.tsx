import { useContext } from 'react';
import type { MouseEventHandler, ReactNode } from 'react';
import { Link } from 'react-router';
import { ArchiveIcon, ArrowTopRightIcon, ViewGridIcon } from '@radix-ui/react-icons';
import type { ProjectListItem, TvSummary } from '@comfyshop/api-client';
import type { MediaRendererProps } from '@comfyshop/media';
import { SearchField, Select } from '@comfyshop/ui';
import { t } from '../app/i18n';
import { locale } from '../app/language';
import { tvPath } from '../app/tv-route';
import { projectsPath, ScopedWorkspace } from '../app/workspace-scope';
import { MediaCardContent } from './media-cards';
import { PageToolbar } from './page-toolbar';
import type { WorkspaceRecordKind } from './workspace-record-form';

export function WorkspaceRecordToolbar({
  kind,
  text,
  archived,
  setText,
  setArchived,
  children,
}: {
  kind: WorkspaceRecordKind;
  text: string;
  archived: boolean;
  setText: (text: string) => void;
  setArchived: (archived: boolean) => void;
  children?: ReactNode;
}) {
  const label = t(`${kind}.search`);
  return (
    <PageToolbar className="project-index-toolbar">
      <SearchField
        aria-label={label}
        placeholder={label}
        clearLabel={t('app.clearSearch')}
        maxLength={80}
        value={text}
        onValueChange={setText}
      />
      <Select
        label={t(`${kind}.status`)}
        compactFilter={!archived}
        value={archived ? 'archived' : 'active'}
        options={[
          { value: 'active', label: t('projects.active') },
          { value: 'archived', label: t('projects.archived') },
        ]}
        onValueChange={(value) => setArchived(value === 'archived')}
      />
      {children && <div className="project-index-actions">{children}</div>}
    </PageToolbar>
  );
}

type RecordCardProps<Item> = MediaRendererProps<Item> & {
  onClick?: MouseEventHandler<HTMLAnchorElement>;
  compact?: boolean;
  compactDetail?: string;
  href?: string;
};

export function ProjectCard({
  data,
  index,
  width,
  onClick,
  compact,
  compactDetail,
  href,
}: RecordCardProps<ProjectListItem>) {
  const target = useContext(ScopedWorkspace)?.target;
  return (
    <WorkspaceRecordCard
      record={data}
      to={href ?? projectsPath(target, data.id)}
      coverImage={data.cover}
      placeholder={<ArchiveIcon />}
      index={index}
      width={width}
      onClick={onClick}
      compact={compact}
      compactDetail={compactDetail}
    />
  );
}

export function TvCard({
  data,
  width,
  index,
  onClick,
  compact,
  compactDetail,
  href,
}: RecordCardProps<TvSummary>) {
  const target = useContext(ScopedWorkspace)?.target;
  return (
    <WorkspaceRecordCard
      record={data}
      to={href ?? tvPath(target, data.id)}
      media={data.cover ?? null}
      placeholder={<ViewGridIcon />}
      index={index}
      width={width}
      onClick={onClick}
      compact={compact}
      compactDetail={compactDetail}
    />
  );
}

function WorkspaceRecordCard({
  record,
  to,
  media = null,
  coverImage,
  placeholder,
  index,
  width,
  onClick,
  compact = false,
  compactDetail,
}: {
  record: { name: string; description?: string; created: number };
  to: string;
  index: number;
  width: number;
  onClick?: MouseEventHandler<HTMLAnchorElement>;
  compact?: boolean;
  compactDetail?: string;
} & Pick<React.ComponentProps<typeof MediaCardContent>, 'coverImage' | 'placeholder'> & {
    media?: React.ComponentProps<typeof MediaCardContent>['media'];
  }) {
  const created = new Date(record.created);
  return (
    <article className={compact ? 'media-card media-card--compact' : 'media-card project-card'}>
      <Link
        className="media-card-open"
        to={to}
        aria-label={record.name}
        aria-description={compactDetail}
        onClick={onClick}
      >
        <MediaCardContent
          media={media}
          coverImage={coverImage}
          placeholder={placeholder}
          index={index}
          width={width}
          compact={compact}
          compactDetail={compactDetail}
          title={compact ? record.name : undefined}
        />
        {!compact && (
          <span className="project-card-summary">
            <span className="project-card-title">
              <strong>{record.name}</strong>
              <ArrowTopRightIcon aria-hidden="true" />
            </span>
            {record.description && (
              <span className="project-card-description">{record.description}</span>
            )}
            <time dateTime={created.toISOString()}>
              {created.toLocaleDateString(locale, { dateStyle: 'medium' })}
            </time>
          </span>
        )}
      </Link>
    </article>
  );
}
