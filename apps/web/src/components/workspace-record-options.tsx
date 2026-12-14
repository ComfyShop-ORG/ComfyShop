import type { ReactNode } from 'react';
import { CheckIcon } from '@radix-ui/react-icons';
import { DropdownMenu } from '@comfyshop/ui';
import type { UseInfiniteQueryResult } from '@tanstack/react-query';
import { t } from '../app/i18n';

type RecordOption = { id: string; name: string };

export function WorkspaceRecordOptions({
  query,
  records,
  label,
  pinned,
  value,
  onValueChange,
  onCloseAutoFocus,
  allowNone = false,
  children,
}: {
  query: Pick<
    UseInfiniteQueryResult,
    | 'hasNextPage'
    | 'isFetching'
    | 'error'
    | 'isPending'
    | 'isFetchNextPageError'
    | 'fetchNextPage'
    | 'refetch'
  >;
  records: RecordOption[];
  label: string;
  pinned?: RecordOption;
  value: string;
  onValueChange: (value: string) => void;
  onCloseAutoFocus?: (event: Event) => void;
  allowNone?: boolean;
  children?: ReactNode;
}) {
  const options: RecordOption[] = pinned
    ? [pinned, ...records.filter(({ id }) => id !== pinned.id)]
    : [...records];
  if (allowNone) options.unshift({ id: 'none', name: t('projects.none') });
  const loadMore = () => query.fetchNextPage({ cancelRefetch: false });

  return (
    <DropdownMenu.Portal>
      <DropdownMenu.Content
        className={allowNone ? 'ui-menu project-menu project-menu--field' : 'ui-menu project-menu'}
        aria-label={label}
        aria-labelledby={undefined}
        align="start"
        sideOffset={allowNone ? 4 : 8}
        collisionPadding={12}
        onCloseAutoFocus={onCloseAutoFocus}
        onScroll={(event) => {
          const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
          if (
            query.hasNextPage &&
            !query.isFetching &&
            !query.error &&
            scrollHeight - scrollTop <= clientHeight * 1.5
          )
            void loadMore();
        }}
      >
        <RecordChoices options={options} value={value} onValueChange={onValueChange} />
        {(query.hasNextPage || query.error) && (
          <DropdownMenu.Item
            className="ui-menu-item"
            disabled={query.isFetching}
            onSelect={(event) => {
              event.preventDefault();
              if (query.error && !query.isFetchNextPageError)
                void query.refetch({ cancelRefetch: false });
              else void loadMore();
            }}
          >
            {t(
              query.error ? 'app.retry' : query.isFetching ? 'common.loading' : 'taskList.loadMore',
            )}
          </DropdownMenu.Item>
        )}
        {query.isPending && !query.error && (
          <div className="ui-menu-item muted" role="status">
            {t('common.loading')}
          </div>
        )}
        {children}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  );
}

export function RecordChoices({
  options,
  value,
  onValueChange,
}: {
  options: RecordOption[];
  value: string;
  onValueChange: (id: string) => void;
}) {
  return (
    <DropdownMenu.RadioGroup value={value} onValueChange={onValueChange}>
      {options.map(({ id, name }) => (
        <DropdownMenu.RadioItem className="ui-menu-item" key={id} value={id}>
          <span>{name}</span>
          <DropdownMenu.ItemIndicator>
            <CheckIcon aria-hidden="true" />
          </DropdownMenu.ItemIndicator>
        </DropdownMenu.RadioItem>
      ))}
    </DropdownMenu.RadioGroup>
  );
}
