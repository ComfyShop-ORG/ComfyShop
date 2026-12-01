import { useContext, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { HamburgerMenuIcon } from '@radix-ui/react-icons';
import { DropdownMenu, IconButton } from '@comfyshop/ui';
import { t } from '../../app/i18n';
import { tvPath } from '../../app/tv-route';
import { ScopedWorkspace } from '../../app/workspace-scope';
import { WorkspaceRecordOptions } from '../../components/workspace-record-options';
import { useTvPages } from './tv-queries';
import type { useTvDocument } from './use-tv-document';

export function TvSwitchMenu({ document }: { document: ReturnType<typeof useTvDocument> }) {
  const [open, setOpen] = useState(false);
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const target = useContext(ScopedWorkspace)?.target;
  const tv = document.data;
  const query = useTvPages('', tv?.archivedAt != null, open && !!tv);
  if (!tv) return null;
  const records = query.data?.pages.flatMap((page) => page.items) ?? [];
  const label = t('tv.switch');

  return (
    <DropdownMenu.Root onOpenChange={setOpen}>
      <DropdownMenu.Trigger asChild>
        <IconButton size="small" label={label}>
          <HamburgerMenuIcon aria-hidden="true" />
        </IconButton>
      </DropdownMenu.Trigger>
      <WorkspaceRecordOptions
        query={query}
        records={records}
        label={label}
        pinned={tv}
        value={tv.id}
        onValueChange={(id) => {
          if (id === tv.id) return;
          const next = new URLSearchParams();
          if (params.get('view') === 'overview') {
            next.set('view', 'overview');
            const tab = params.get('tab');
            if (tab) next.set('tab', tab);
          }
          void document
            .flush()
            .then(() => navigate({ pathname: tvPath(target, id), search: next.toString() }))
            .catch(() => undefined);
        }}
      />
    </DropdownMenu.Root>
  );
}
