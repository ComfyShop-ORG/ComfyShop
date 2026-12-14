import { useState } from 'react';
import { Button, Select, Tabs, TabsList } from '@comfyshop/ui';
import { t } from '../../web/src/app/i18n';
import { language } from '../../web/src/app/language';
import { useWorkflowListFilters } from '../../web/src/app/use-workflow-list-filters';
import { useWorkspace } from '../../web/src/app/use-workspace';
import { PageToolbar, TabbedToolbar } from '../../web/src/components/page-toolbar';
import { workflowCategoryMenu } from '../../web/src/domain/workflow-categories';
import { WorkflowCollection } from '../../web/src/features/catalog/workflow-collection';
import { WorkflowImport } from '../../web/src/features/workspace/workflow-import';
import { ActiveMark } from '../../web/src/motion';
import { Cases } from './cases';
import { LocalComfy } from './local-comfy';
import locales from './locales.json';

const labels = locales[language];

/** 复用个人空间的目录和详情，案例只提供浏览及复制入口。 */
export function CatalogPage() {
  const { category, setCategory } = useWorkflowListFilters();
  const { canEditWorkspace, workspaceScope } = useWorkspace();
  const [tab, setTab] = useState('workflows');
  return (
    <main className="page">
      <Tabs.Root value={tab} onValueChange={setTab}>
        <TabbedToolbar
          navigation={
            <TabsList className="filter-group" aria-label={labels.workflows}>
              {(['workflows', 'cases'] as const).map((key) => (
                <Tabs.Trigger key={key} value={key} asChild>
                  <Button variant="ghost">
                    {tab === key && <ActiveMark group="desktop-catalog" />}
                    {labels[key]}
                  </Button>
                </Tabs.Trigger>
              ))}
            </TabsList>
          }
          actions={
            <div className="filter-group catalog-sort">
              {!workspaceScope && <LocalComfy />}
              {tab === 'workflows' && canEditWorkspace && (
                <WorkflowImport categoryFilter={category} />
              )}
            </div>
          }
        >
          <Tabs.Content value="workflows">
            <PageToolbar>
              <Select
                label={t('catalogPage.workflowCategory')}
                compactFilter={category === 'all'}
                options={workflowCategoryMenu}
                value={category}
                onValueChange={setCategory}
              />
            </PageToolbar>
            <WorkflowCollection
              scope="mine"
              category={category}
              onReset={() => setCategory('all')}
            />
          </Tabs.Content>
          <Tabs.Content value="cases">
            <Cases />
          </Tabs.Content>
        </TabbedToolbar>
      </Tabs.Root>
    </main>
  );
}
