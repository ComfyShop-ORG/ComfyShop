import { useDeferredValue, useRef } from 'react';
import { useSearchParams } from 'react-router';
import { Button, SearchField } from '@comfyshop/ui';
import { DatePicker } from '@comfyshop/ui/date-picker';
import { t } from '../../app/i18n';
import { locale } from '../../app/language';
import { ExecutionCollection } from '../../components/execution-collection';
import { FilterToolbar } from '../../components/page-toolbar';
import { localDayBounds } from '../../data/local-day';
import type { ReplayAction } from '../../domain/types';
import { ProjectDelivery } from '../projects/project-delivery';

function localDay(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return undefined;
  const date = new Date(`${value}T00:00:00`);
  const [, month, day] = value.split('-').map(Number);
  if (month !== date.getMonth() + 1 || day !== date.getDate()) return undefined;
  return {
    date,
    filters: localDayBounds(date),
  };
}

function dateParam(date: Date | undefined) {
  if (!date) return '';
  return [
    String(date.getFullYear()).padStart(4, '0'),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

export function WorkspaceResults({
  onReplay,
  projectId,
  projectArchived = false,
  tvId,
}: {
  onReplay: ReplayAction;
  projectId?: string;
  projectArchived?: boolean;
  tvId?: string;
}) {
  const [params, setParams] = useSearchParams();
  const search = useRef<HTMLInputElement>(null);
  const name = (params.get('workflow') ?? '').slice(0, 120);
  const day = localDay(params.get('date') ?? '');
  const workflowName = useDeferredValue(name.trim());
  const batch = projectId ? (params.get('batch') ?? '') : '';
  const picked = params.get('picked') === '1';
  const delivery =
    !!projectId && !params.has('result') && (params.get('delivery') === '1' || !!batch);
  const filters =
    workflowName || day ? { workflow_name: workflowName || undefined, ...day?.filters } : undefined;

  function change(key: 'workflow' | 'date' | 'batch' | 'picked', value: string) {
    // 连续调整筛选时，浏览器地址可能已经更新，路由还在等待重新渲染。
    const next = new URLSearchParams(window.location.search);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true, preventScrollReset: true });
  }

  function clear() {
    const next = new URLSearchParams(window.location.search);
    next.delete('workflow');
    next.delete('date');
    setParams(next, { replace: true, preventScrollReset: true });
  }

  function toggleDelivery() {
    const next = new URLSearchParams(params);
    if (delivery) {
      next.delete('delivery');
      next.delete('batch');
      next.delete('picked');
    } else next.set('delivery', '1');
    setParams(next, { replace: true, preventScrollReset: true });
  }

  return (
    <>
      <FilterToolbar onClear={name || day ? clear : undefined} focusOnClear={search}>
        <div className="results-filter-fields">
          <SearchField
            ref={search}
            aria-label={t('workspaceResults.workflowName')}
            placeholder={t('workspaceResults.searchByName')}
            clearLabel={t('app.clearSearch')}
            value={name}
            maxLength={120}
            onValueChange={(value) => change('workflow', value)}
          />
          <DatePicker
            label={t('workspaceResults.date')}
            todayLabel={t('workspaceResults.today')}
            clearLabel={t('workspaceResults.clearDate')}
            locale={locale}
            value={day?.date}
            onValueChange={(value) => change('date', dateParam(value))}
          />
        </div>
        {projectId && (
          <Button onClick={toggleDelivery}>
            {t(delivery ? 'projectDelivery.back' : 'projectDelivery.open')}
          </Button>
        )}
      </FilterToolbar>
      {delivery ? (
        <ProjectDelivery
          key={JSON.stringify([projectId, batch, picked, filters])}
          projectId={projectId}
          archived={projectArchived}
          filters={{ ...filters, batch_id: batch || undefined }}
          picked={picked}
          onPicked={(value) => change('picked', value ? '1' : '')}
          onClearBatch={() => change('batch', '')}
        />
      ) : (
        <ExecutionCollection
          filters={filters}
          onReplay={onReplay}
          projectId={projectId}
          tvId={tvId}
        />
      )}
    </>
  );
}
