import { Button, Tabs, TabsList } from '@comfyshop/ui';
import { t } from '../app/i18n';
import { ActiveMark } from '../motion';

const tabs = [
  { id: 'results', label: t('taskDetails.results') },
  { id: 'works', label: t('workCollection.works') },
  { id: 'tasks', label: t('workspacePage.tasks') },
  { id: 'workflows', label: t('app.workflows') },
  { id: 'assets', label: t('projects.referenceAssets') },
] as const;

export function collectionTab(value: string | null) {
  return tabs.find(({ id }) => id === value)?.id ?? 'results';
}

export function CollectionTabs({
  tab,
  label,
  group,
}: {
  tab: ReturnType<typeof collectionTab>;
  label: string;
  group: string;
}) {
  return (
    <TabsList className="filter-group" aria-label={label}>
      {tabs.map((item) => (
        <Tabs.Trigger key={item.id} value={item.id} asChild>
          <Button variant="ghost">
            {tab === item.id && <ActiveMark group={group} />}
            {item.label}
          </Button>
        </Tabs.Trigger>
      ))}
    </TabsList>
  );
}
