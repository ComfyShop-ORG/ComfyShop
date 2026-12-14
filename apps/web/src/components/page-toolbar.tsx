import { createContext, useContext, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ResetIcon } from '@radix-ui/react-icons';
import { IconButton } from '@comfyshop/ui';
import { t } from '../app/i18n';

const ToolbarHost = createContext<HTMLDivElement | null | undefined>(undefined);

export function TabbedToolbar({
  navigation,
  actions,
  className,
  children,
}: {
  navigation: ReactNode;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  return (
    <ToolbarHost.Provider value={host}>
      <div className={['tabbed-toolbar', 'ui-toolbar', className].filter(Boolean).join(' ')}>
        {navigation}
        <div className="tabbed-toolbar-controls">
          <div className="tabbed-toolbar-tools" ref={setHost} />
          {actions}
        </div>
      </div>
      {children}
    </ToolbarHost.Provider>
  );
}

export function PageToolbar({
  className,
  standalone,
  children,
}: {
  className?: string;
  standalone?: boolean;
  children: ReactNode;
}) {
  const host = useContext(ToolbarHost);
  const nested = !standalone && host !== undefined;
  const content = (
    <div className={['page-toolbar', !nested && 'ui-toolbar', className].filter(Boolean).join(' ')}>
      {children}
    </div>
  );
  return nested ? host && createPortal(content, host) : content;
}

export function FilterToolbar({
  children,
  onClear,
  focusOnClear,
  standalone,
}: {
  children: ReactNode;
  onClear?: () => void;
  focusOnClear: RefObject<HTMLElement | null>;
  standalone?: boolean;
}) {
  return (
    <PageToolbar className="filter-toolbar" standalone={standalone}>
      {children}
      {onClear && (
        <IconButton
          responsiveLabel
          label={t('workspaceResults.clearFilters')}
          onClick={() => {
            onClear();
            focusOnClear.current?.focus({ preventScroll: true });
          }}
        >
          <ResetIcon className="ui-compact-icon" aria-hidden="true" />
        </IconButton>
      )}
    </PageToolbar>
  );
}
