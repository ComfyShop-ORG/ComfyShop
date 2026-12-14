import { useState } from 'react';
import { ArrowLeftIcon, Cross2Icon, PlusIcon } from '@radix-ui/react-icons';
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  Field,
  FileInput,
  IconButton,
  TextArea,
} from '@comfyshop/ui';
import type { Asset, Execution, TvNode, Workflow } from '@comfyshop/api-client';
import { t } from '../../../app/i18n';
import { useDialogFocus } from '../../../components/use-dialog-focus';
import { PickerDialogContent } from '../../../components/picker-dialog';
import { AssetLibraryCollection } from '../../assets/asset-library-collection';
import { ParameterValueField } from '../../workflows/parameter-value-field';
import { RunMachineField } from '../../workflows/run-machine-field';
import { canReusePortrait } from './recipe';
import { type Close, type Studio, useDesign, useStudio } from './use-studio';
import { Details, examples, History, Official, Sheet, type Shot, useRoleResults } from './gallery';
import '../../../styles/tv-studio.css';

function Sources({ studio, max }: { studio: Studio; max: number }) {
  const [pick, setPick] = useState(false);
  const { sources, setSources, add, addFiles } = studio;
  return (
    <div className="tv-studio-row">
      {sources.map((ref) => (
        <span key={ref.id} className="tv-studio-ref">
          <img src={ref.src} alt={ref.label} />
          <IconButton
            size="small"
            label={t('mediaEdit.removeMaterial', ref.label)}
            className="media-glass ui-glass"
            onClick={() => setSources((list) => list.filter((r) => r.id !== ref.id))}
          >
            <Cross2Icon />
          </IconButton>
        </span>
      ))}
      {sources.length < max && (
        <>
          <FileInput
            variant="inline"
            multiple
            accept="image/png,image/jpeg,image/webp"
            onChange={(e) => {
              if (e.target.files) addFiles(e.target.files);
              e.target.value = '';
            }}
          >
            <PlusIcon />
            {t('tv.studioRef')}
          </FileInput>
          <Button variant="ghost" size="small" onClick={() => setPick(true)}>
            {t('assetLibrary.choose')}
          </Button>
        </>
      )}
      <Dialog.Root open={pick} onOpenChange={setPick}>
        {pick && (
          <PickerDialogContent title={t('assetLibrary.choose')} description={t('tv.studioHint')}>
            {(root) => (
              <AssetLibraryCollection
                picking
                fixedKind="image"
                scrollRoot={root}
                onOpen={(asset) => {
                  add({ id: asset.id, asset, label: asset.filename, src: asset.media.src });
                  setPick(false);
                }}
              />
            )}
          </PickerDialogContent>
        )}
      </Dialog.Root>
    </div>
  );
}

function Creator({ studio, workflow }: { studio: Studio; workflow: Workflow }) {
  const {
    form,
    available,
    machine,
    choose,
    values,
    setDraft,
    generate,
    configure,
    pending,
    issue,
    max,
  } = useDesign(studio, workflow);
  const { idea, setIdea, action } = studio;
  const busy = action.busy;
  const configured = !!form?.parameterLayout.length;
  const disabled = busy || !!pending;
  const take = values.groups.default.some(
    (row) => row.nodeId === 'act-take' && !values.inactive.has(row.id),
  );
  const fields = (section: 'default' | 'advanced') =>
    values.groups[section].map((row) =>
      row.nodeId !== 'idea' &&
      row.kind !== 'image' &&
      !values.inactive.has(row.id) &&
      !(take && row.nodeId.startsWith('act-face-')) ? (
        <div key={row.id} data-kind={row.kind}>
          <ParameterValueField
            field={{ ...row, label: row.displayName || row.label, primary: true }}
            value={values.values[row.id]}
            id={'role-' + row.id}
            help={row.help ?? undefined}
            disabled={disabled}
            onChange={(v) => {
              if (typeof v !== 'object' || v === null) setDraft((old) => ({ ...old, [row.id]: v }));
            }}
          />
        </div>
      ) : null,
    );
  return (
    <>
      <div className="tv-studio-scroll">
        <fieldset className="tv-studio-fields" disabled={disabled}>
          <Field label={t('tv.studioIdea')} htmlFor="role-idea">
            <TextArea
              id="role-idea"
              rows={3}
              maxLength={8000}
              value={idea}
              placeholder={t('tv.studioExample')}
              onChange={(e) => setIdea(e.target.value)}
            />
          </Field>
          <Sources studio={studio} max={max || 6} />
          {configured && <div className="tv-studio-options">{fields('default')}</div>}
          <RunMachineField
            id="role-machine"
            machine={machine}
            machines={available}
            onValueChange={choose}
            disabled={disabled}
          />
          {configured && (
            <details>
              <summary>{t('runForm.advancedParameters')}</summary>
              <div className="tv-studio-fields">{fields('advanced')}</div>
            </details>
          )}
        </fieldset>
      </div>
      {issue && (
        <p className="form-error" role="alert">
          {issue}
        </p>
      )}
      <footer className="tv-studio-row">
        {form && !configured ? (
          <Button
            variant="primary"
            disabled={busy || !!issue}
            onClick={() => void action.run(configure)}
          >
            {t('tv.studioConfigure')}
          </Button>
        ) : (
          <Button
            variant="primary"
            disabled={busy || !!issue || !form || (!idea.trim() && !studio.sources.length)}
            onClick={() => void action.run(generate)}
          >
            {busy ? t('common.loading') : pending ? t('tv.studioRetry') : t('tv.studioGenerate')}
          </Button>
        )}
      </footer>
    </>
  );
}

type Props = {
  selection: TvNode[];
  place: (asset: Asset) => Promise<TvNode | undefined>;
  close: Close;
};
export default function CharacterStudio({ selection, place, close }: Props) {
  const studio = useStudio(selection, close);
  const { action, workflow, pages } = studio;
  const { titleRef, focusProps } = useDialogFocus();
  const [tab, setTab] = useState<'Create' | 'Official' | 'Mine'>('Create');
  const [role, setRole] = useState<(typeof examples)[number]>();
  const [run, setRun] = useState<Execution>();
  const results = useRoleResults(run);
  const group = role?.shots ?? results.group;
  const [shot, setShot] = useState<Shot>(examples[0].shots[0]);
  const [picked, showShot] = useState(false);

  function view(s: Shot) {
    setShot(s);
    showShot(true);
  }
  function reset() {
    setRole(undefined);
    setRun(undefined);
    showShot(false);
    action.clearError();
  }
  const source = tab === 'Create' ? studio.sources[0] : undefined;
  const portrait = tab === 'Create' ? studio.portrait?.preview : undefined;
  const preview = source
    ? { src: source.src, alt: source.label, caption: t('tv.studioRef') }
    : portrait
      ? { src: portrait, alt: t('tv.studio.portrait'), caption: t('tv.studio.portrait') }
      : picked
        ? {
            src: shot.media.src,
            alt: shot.title,
            caption: (role ? role.name + ' · ' : '') + shot.title,
          }
        : {
            src: examples[0].shots[0].media.src,
            alt: examples[0].name,
            caption: t('tv.studioSample'),
          };
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !action.busy) close();
      }}
    >
      <DialogContent className="tv-role-dialog" aria-describedby={undefined} {...focusProps}>
        <header className="tv-studio-header">
          <Dialog.Title ref={titleRef} tabIndex={-1}>
            {t('tv.studio')}
          </Dialog.Title>
          <div className="tv-studio-row">
            {(['Create', 'Official', 'Mine'] as const).map((k) => (
              <Button
                key={k}
                size="small"
                variant={tab === k ? 'secondary' : 'ghost'}
                aria-pressed={k === tab}
                disabled={action.busy}
                onClick={() => {
                  reset();
                  setTab(k);
                }}
              >
                {t(`tv.studio${k}`)}
              </Button>
            ))}
          </div>
          <DialogClose label={t('common.close')} disabled={action.busy} />
        </header>
        <div className="tv-studio-body">
          <figure data-example={!source && !portrait && !picked}>
            <img key={preview.src} alt={preview.alt} src={preview.src} />
            <figcaption>{preview.caption}</figcaption>
          </figure>
          <div className="tv-studio-panel">
            <section hidden={tab !== 'Create'}>
              {workflow ? (
                <Creator
                  key={workflow.versionId + (studio.portrait?.key ?? '')}
                  studio={studio}
                  workflow={workflow}
                />
              ) : pages.isPending ? (
                <p>{t('common.loading')}</p>
              ) : pages.error ? (
                <p role="alert">{pages.error.message}</p>
              ) : (
                <div className="tv-studio-intro">
                  <h3>Qwen Image 2.1 × SeedVR2</h3>
                  <p className="form-hint">{t('tv.studioInstallHint')}</p>
                  <Button
                    disabled={action.busy || !studio.canEditWorkspace}
                    variant="primary"
                    onClick={() => void action.run(studio.install)}
                  >
                    {t('tv.studioInstall')}
                  </Button>
                </div>
              )}
            </section>
            {tab !== 'Create' && (
              <section>
                {(role || run) && (
                  <div className="tv-studio-row">
                    <Button variant="ghost" size="small" onClick={reset}>
                      <ArrowLeftIcon />
                      {t(tab === 'Official' ? 'tv.studioOfficial' : 'tv.studioMine')}
                    </Button>
                    {role && <strong>{role.name}</strong>}
                    {run && canReusePortrait(workflow, run) && (
                      <Button
                        size="small"
                        disabled={action.busy}
                        onClick={() =>
                          void action.run(async () => {
                            await studio.reuse(run, results.preview);
                            reset();
                            setTab('Create');
                          })
                        }
                      >
                        {t('tv.studioReuse')}
                      </Button>
                    )}
                  </div>
                )}
                {tab === 'Official' ? (
                  role ? (
                    <Sheet role={role} selected={shot} select={view} />
                  ) : (
                    <Official
                      select={(r) => {
                        setRole(r);
                        view(r.shots[0]);
                      }}
                    />
                  )
                ) : run ? (
                  <Details run={run} select={view} query={results.query} />
                ) : (
                  <History
                    open={(r) => {
                      showShot(false);
                      setRun(r);
                    }}
                  />
                )}
                {(group || picked) && (
                  <footer className="tv-studio-row">
                    {group && (
                      <Button
                        disabled={action.busy}
                        onClick={() =>
                          void action.run(() =>
                            studio.addGroup(role?.name ?? t('tv.studio'), group),
                          )
                        }
                      >
                        {t('tv.studioGroup')}
                      </Button>
                    )}
                    {picked && (
                      <>
                        <Button
                          disabled={action.busy}
                          onClick={() =>
                            void action.run(async () => {
                              const n = await place(await studio.load(shot.ref));
                              if (n) close();
                            })
                          }
                        >
                          {t('imageEdit.saveToCanvas')}
                        </Button>
                        <Button
                          variant="primary"
                          disabled={action.busy}
                          onClick={() => {
                            studio.add(shot.ref);
                            reset();
                            setTab('Create');
                          }}
                        >
                          {t('tv.studioUse')}
                        </Button>
                      </>
                    )}
                  </footer>
                )}
              </section>
            )}
            {action.error && (
              <p className="form-error" role="alert">
                {action.error}
              </p>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog.Root>
  );
}
