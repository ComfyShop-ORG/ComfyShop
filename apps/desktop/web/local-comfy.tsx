import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Dialog, DialogClose, DialogContent, Field, Input } from '@comfyshop/ui';
import { t } from '../../web/src/app/i18n';
import { language } from '../../web/src/app/language';
import { useMediaQuery } from '../../web/src/app/use-media-query';
import { useMachines, useSession } from '../../web/src/app/use-workspace';
import { StatusMark } from '../../web/src/components/status-mark';
import { useAction } from '../../web/src/components/use-action';
import locales from './locales.json';

const labels = locales[language];
type LocalConnection = { machineId: string; port: number | null; activePort: number | null };

async function readConnection(signal: AbortSignal): Promise<LocalConnection> {
  const response = await fetch('/_desktop/comfy', { signal, cache: 'no-store' });
  if (!response.ok) throw new Error(labels.unavailable);
  return response.json() as Promise<LocalConnection>;
}

/** 目录和工作机页共用同一份心跳。端口探测成功后，仍需工作机完成节点同步。 */
export function LocalComfy() {
  const compact = useMediaQuery('(max-width: 480px)');
  const machines = useMachines(true, { live: true });
  const { data: session } = useSession();
  const connection = useQuery({
    queryKey: ['desktop-comfy', session?.user?.id],
    enabled: !!session?.user,
    queryFn: ({ signal }) => readConnection(signal),
    refetchInterval: (query) => (query.state.data?.activePort ? false : 2000),
  });
  const local = connection.data;
  const machine = machines.data?.items.find(({ id }) => id === local?.machineId);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const id = useId();
  const { busy, run, error, clearError } = useAction();
  const connected =
    local?.activePort &&
    machine?.online &&
    machine.nodeCount > 0 &&
    (machine.comfyStatus === 'idle' || machine.comfyStatus === 'busy');
  const status =
    machines.isError || connection.isError
      ? labels.unavailable
      : connected
        ? labels.connected.replace('{{arg0}}', String(local.activePort))
        : labels.waiting;
  const port = draft === '' ? null : Number(draft);
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        if (next) {
          setDraft(String(local?.port ?? ''));
          clearError();
        }
        setOpen(next);
      }}
    >
      <Dialog.Trigger asChild>
        <Button title={labels.settings} aria-label={status}>
          <StatusMark tone={connected ? 'success' : 'waiting'} />
          {compact && connected ? 'ComfyUI · ' + String(local.activePort) : status}
        </Button>
      </Dialog.Trigger>
      <DialogContent size="form">
        <div className="compact-dialog-heading">
          <Dialog.Title>{labels.settings}</Dialog.Title>
          <DialogClose label={t('common.close')} disabled={busy} />
        </div>
        <Dialog.Description className="form-hint">{labels.hint}</Dialog.Description>
        <form
          className="machine-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!local || machine?.busy || busy) return;
            void run(async () => {
              const response = await fetch('/_desktop/comfy', {
                method: 'PUT',
                headers: {
                  'Content-Type': 'application/json',
                  'X-CSRF-Token': session?.csrfToken ?? '',
                },
                body: JSON.stringify({ port }),
              });
              if (!response.ok)
                throw new Error(response.status === 409 ? labels.busy : labels.unavailable);
              await Promise.all([connection.refetch(), machines.refetch()]);
              setOpen(false);
            });
          }}
        >
          <Field label={labels.port} htmlFor={id}>
            <Input
              id={id}
              inputMode="numeric"
              pattern="[0-9]{1,5}"
              maxLength={5}
              placeholder={labels.automatic}
              autoComplete="off"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              readOnly={busy}
            />
          </Field>
          <span className="form-hint" role="status">
            {machine?.busy ? labels.busy : status}
          </span>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <div className="compact-dialog-footer">
            <Button
              type="button"
              variant="ghost"
              disabled={busy || !draft}
              onClick={() => setDraft('')}
            >
              {labels.automatic}
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={
                busy ||
                !local ||
                !!machine?.busy ||
                port === local.port ||
                (port !== null && (!Number.isInteger(port) || port < 1 || port > 65535))
              }
            >
              {t('machinesPage.save')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog.Root>
  );
}
