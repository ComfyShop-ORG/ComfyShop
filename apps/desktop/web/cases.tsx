import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Dialog, DialogClose, DialogContent, Select } from '@comfyshop/ui';
import { t } from '../../web/src/app/i18n';
import { language } from '../../web/src/app/language';
import { tvPath } from '../../web/src/app/tv-route';
import { useSession, useWorkspace } from '../../web/src/app/use-workspace';
import { projectsPath, workspaceSelectionPath } from '../../web/src/app/workspace-scope';
import { MediaGrid } from '../../web/src/components/media-grid';
import type { CardView } from '../../web/src/components/media-grid';
import { useAction } from '../../web/src/components/use-action';
import locales from './locales.json';
import './cases.css';

const labels = locales[language];
const text = language === 'zh' || language === 'zh-tw' ? 'zh' : 'en';

type Translation = { zh: string; en: string };
type Case = {
  id: string;
  title: Translation;
  brief: Translation;
  media: CardView['media'];
  workflows: string[];
};
type Flow = {
  title: Translation;
  tip: Translation;
  samples: { file: string }[];
  model?: { name: string; directory: string };
};
type Copy = { projectId: string; canvasId: string | null };
type Library = {
  cases: Case[];
  workflows: Record<string, Flow>;
  copies: Record<string, Copy | null>;
  demo: { teamId: string; projects: Record<string, Copy> } | null;
};

function Preview({ file, title }: { file: string; title: string }) {
  const src = '/_desktop/examples/' + encodeURIComponent(file);
  if (file.endsWith('.mp4')) return <video controls playsInline src={src} aria-label={title} />;
  if (file.endsWith('.mp3')) return <audio controls src={src} aria-label={title} />;
  return <img src={src} alt={title} />;
}

function CaseDialog({ item, library, close }: { item: Case; library: Library; close: () => void }) {
  const [key, choose] = useState(item.workflows[0]);
  const [sample, setSample] = useState('0');
  const flow = library.workflows[key];
  const { data: session } = useSession();
  const { workspaceTeam } = useWorkspace();
  const navigate = useNavigate();
  const queries = useQueryClient();
  const { busy, run, error } = useAction(labels.missing);
  const copy = library.copies[item.id];
  const demo = library.demo;
  const watchingDemo = workspaceTeam?.id === demo?.teamId && !!demo;
  const tv = (watchingDemo ? demo?.projects[item.id] : copy)?.canvasId;

  function openProject(project: Copy, teamId?: string) {
    void navigate(
      workspaceSelectionPath(projectsPath(undefined, project.projectId) + '?tab=assets', teamId),
    );
  }
  async function importCase() {
    const response = await fetch(
      '/_desktop/cases/' + encodeURIComponent(item.id) + '?language=' + text,
      {
        method: 'POST',
        headers: { 'X-CSRF-Token': session?.csrfToken ?? '' },
      },
    );
    if (!response.ok) throw new Error(labels.missing);
    const result = (await response.json()) as Copy;
    await queries.invalidateQueries({
      predicate: ({ queryKey }) =>
        ['desktop-cases', 'projects', 'workflows', 'tvs', 'assets', 'workspace'].includes(
          String(queryKey[0]),
        ),
    });
    openProject(result);
  }

  return (
    <Dialog.Root
      open
      onOpenChange={(next) => {
        if (!next && !busy) close();
      }}
    >
      <DialogContent size="form" className="desktop-case">
        <div className="compact-dialog-heading">
          <Dialog.Title>{item.title[text]}</Dialog.Title>
          <DialogClose label={t('common.close')} disabled={busy} />
        </div>
        <Dialog.Description className="form-hint">{item.brief[text]}</Dialog.Description>
        <div className="desktop-case-controls">
          {item.workflows.length > 1 ? (
            <Select
              label={labels.workflow}
              value={key}
              options={item.workflows.map((value) => ({
                value,
                label: library.workflows[value].title[text],
              }))}
              onValueChange={(value) => {
                choose(value);
                setSample('0');
              }}
            />
          ) : (
            <strong>{flow.title[text]}</strong>
          )}
          {flow.samples.length > 1 && (
            <Select
              label={labels.sample}
              value={sample}
              options={flow.samples.map((_, i) => ({
                value: String(i),
                label: labels.sample + ' ' + String(i + 1),
              }))}
              onValueChange={setSample}
            />
          )}
        </div>
        <Preview file={flow.samples[Number(sample)].file} title={flow.title[text]} />
        <p className="form-hint">{flow.tip[text]}</p>
        {flow.model && (
          <code>
            models/{flow.model.directory}/{flow.model.name}
          </code>
        )}
        {!copy && <p className="form-hint">{labels.sampleHint}</p>}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="compact-dialog-footer">
          {demo && (
            <Button
              disabled={busy}
              onClick={() => openProject(demo.projects[item.id], demo.teamId)}
            >
              {labels.viewDemo}
            </Button>
          )}
          {tv && (
            <Button
              disabled={busy}
              onClick={() =>
                void navigate(
                  workspaceSelectionPath(
                    tvPath(undefined, tv),
                    watchingDemo ? demo?.teamId : undefined,
                  ),
                )
              }
            >
              {labels.openTV}
            </Button>
          )}
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => (copy ? openProject(copy) : void run(importCase))}
          >
            {copy ? labels.personal : labels.copy}
          </Button>
        </div>
      </DialogContent>
    </Dialog.Root>
  );
}

export function Cases() {
  const { data: session } = useSession();
  const [active, setActive] = useState<Case | null>(null);
  const { data, isError } = useQuery({
    queryKey: ['desktop-cases', session?.user?.id],
    enabled: !!session?.user,
    queryFn: async ({ signal }): Promise<Library> => {
      const response = await fetch('/_desktop/cases', { signal, cache: 'no-store' });
      if (!response.ok) throw new Error(labels.missing);
      return response.json() as Promise<Library>;
    },
  });
  if (!data)
    return (
      <p className="form-hint" role="status">
        {isError ? labels.missing : t('common.loading')}
      </p>
    );
  return (
    <>
      <MediaGrid
        items={data.cases}
        resetKey={data.cases.map((item) => item.id).join('/')}
        label={labels.cases}
        view={(item) => ({
          label: item.title[text],
          title: item.title[text],
          media: item.media,
          detail:
            item.workflows
              .map(
                (key) =>
                  data.workflows[key].model && data.workflows[key].title[text].split(' · ').at(-1),
              )
              .find(Boolean) ?? labels.noModel,
        })}
        onOpen={(item) => setActive(item)}
      />
      {active && <CaseDialog item={active} library={data} close={() => setActive(null)} />}
    </>
  );
}
