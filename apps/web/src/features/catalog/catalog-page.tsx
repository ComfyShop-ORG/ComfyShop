import { t } from '../../app/i18n.ts';
import { useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import { useWorkflowListFilters } from '../../app/use-workflow-list-filters';
import { Button, SearchField, Select, ToggleGroup } from '@comfyshop/ui';
import { workflowCategoryFilters, workflowCategoryMenu } from '../../domain/workflow-categories';
import { useMediaQuery } from '../../app/use-media-query';
import { WorkflowCollection } from './workflow-collection';
import { ActiveMark } from '../../motion';

export function CatalogPage() {
  const { pathname } = useLocation();
  const [params, setParams] = useSearchParams();
  const searchRef = useRef<HTMLInputElement>(null);
  const urlQuery = pathname === '/' ? (params.get('q') ?? '').slice(0, 120) : '';
  const [search, setSearch] = useState(urlQuery);
  const [syncedQuery, setSyncedQuery] = useState(urlQuery);
  // 使用本地输入状态保留输入法组合过程，历史导航时再从地址同步。
  if (syncedQuery !== urlQuery) {
    setSyncedQuery(urlQuery);
    setSearch(urlQuery);
  }
  function updateSearch(value: string) {
    setSearch(value);
    setSyncedQuery(value);
    const next = new URLSearchParams(params);
    if (value) next.set('q', value);
    else next.delete('q');
    setParams(next, { replace: true, preventScrollReset: true });
  }
  const { category, sort, setCategory, setSort } = useWorkflowListFilters();
  const compact = useMediaQuery('(max-width: 1535px), (max-height: 500px)');
  return (
    <main className="page">
      <div className="page-toolbar catalog-toolbar">
        <div className="catalog-search" role="search">
          <SearchField
            ref={searchRef}
            aria-label={t('app.searchWorkflows')}
            placeholder={t('app.searchWorkflows')}
            clearLabel={t('app.clearSearch')}
            value={search}
            onValueChange={updateSearch}
            maxLength={120}
          />
        </div>
        {compact ? (
          <Select
            className="catalog-category-select"
            label={t('catalogPage.workflowCategory')}
            value={category}
            onValueChange={setCategory}
            options={workflowCategoryMenu}
          />
        ) : (
          <ToggleGroup.Root
            className="filter-group"
            type="single"
            value={category}
            onValueChange={(value) => {
              if (value) setCategory(value);
            }}
            aria-label={t('catalogPage.workflowCategory')}
          >
            {workflowCategoryFilters.map((item) => (
              <ToggleGroup.Item key={item.value} value={item.value} asChild>
                <Button variant="ghost">
                  {item.value === category && <ActiveMark group="catalog-category" />}
                  {item.label}
                </Button>
              </ToggleGroup.Item>
            ))}
          </ToggleGroup.Root>
        )}
        <Select
          className="catalog-sort"
          label={t('catalogPage.sort')}
          value={sort}
          onValueChange={setSort}
          options={[
            { value: 'updated', label: t('catalogPage.recentlyUpdated') },
            { value: 'popular', label: t('catalogPage.mostPopular') },
          ]}
        />
      </div>
      <WorkflowCollection
        search={search}
        category={category}
        sort={sort}
        onReset={() => {
          if (search) {
            updateSearch('');
            searchRef.current?.focus();
          } else setCategory('all');
        }}
      />
    </main>
  );
}
