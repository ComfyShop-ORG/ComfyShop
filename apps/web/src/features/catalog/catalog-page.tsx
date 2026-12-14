import { t } from '../../app/i18n.ts';
import { useRef } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import { Cross2Icon } from '@radix-ui/react-icons';
import { useWorkflowListFilters } from '../../app/use-workflow-list-filters';
import { workflowCatalogSearch } from '../../app/workflow-route';
import { Button, Select, ToggleGroup } from '@comfyshop/ui';
import { PageToolbar } from '../../components/page-toolbar';
import { workflowCategoryFilters, workflowCategoryMenu } from '../../domain/workflow-categories';
import { useMediaQuery } from '../../app/use-media-query';
import { WorkflowCollection } from './workflow-collection';
import { ActiveMark } from '../../motion';

export function CatalogPage() {
  const { pathname } = useLocation();
  const [params, setParams] = useSearchParams();
  const sortRef = useRef<HTMLButtonElement>(null);
  const search = pathname === '/' ? workflowCatalogSearch(params) : '';
  function clearSearch() {
    const next = new URLSearchParams(params);
    next.delete('q');
    setParams(next, { replace: true, preventScrollReset: true });
    sortRef.current?.focus({ preventScroll: true });
  }
  const { category, sort, setCategory, setSort } = useWorkflowListFilters();
  const compact = useMediaQuery('(max-width: 1535px), (max-height: 500px)');
  return (
    <main className="page">
      <PageToolbar>
        {compact ? (
          <Select
            className="catalog-category-select"
            compactFilter={category === 'all'}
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
          ref={sortRef}
          className="catalog-sort"
          compactFilter={sort === 'updated' && 'sort'}
          label={t('catalogPage.sort')}
          value={sort}
          onValueChange={setSort}
          options={[
            { value: 'updated', label: t('catalogPage.recentlyUpdated') },
            { value: 'popular', label: t('catalogPage.mostPopular') },
          ]}
        />
        {search && (
          <Button
            className="catalog-query"
            aria-label={`${t('app.clearSearch')} · ${search}`}
            title={search}
            onClick={clearSearch}
          >
            <span>{search}</span>
            <Cross2Icon aria-hidden="true" />
          </Button>
        )}
      </PageToolbar>
      <WorkflowCollection
        search={search}
        category={category}
        sort={sort}
        onReset={search ? clearSearch : () => setCategory('all')}
      />
    </main>
  );
}
