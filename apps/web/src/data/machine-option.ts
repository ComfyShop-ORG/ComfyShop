import type { Machine } from '@comfyshop/api-client';
import { t } from '../app/i18n';
import { comfyStatusLabel } from '../domain/types';

export function missingComfyCatalog(machine?: Machine) {
  return machine?.worker.kind === 'comfyui' && machine.catalogSyncedAt === null;
}

export function comfyCatalogHint(machine?: Machine) {
  if (!missingComfyCatalog(machine)) return '';
  return t(
    machine?.comfyStatus === 'unreachable'
      ? 'runForm.comfyCatalogUnavailable'
      : 'runForm.waitingForNodeCatalog',
  );
}

function statusLabel(machine: Machine) {
  if (machine.worker.connection === 'account') return t('connection.configured');
  if (!machine.online) return t('machinesPage.offline');
  if (machine.comfyStatus === 'unreachable') return comfyStatusLabel(machine.comfyStatus);
  if (missingComfyCatalog(machine)) return t('machinesPage.catalogNotSynced');
  if (machine.paused) return t('machinesPage.tasksPaused');
  if (machine.busy) return t('machinesPage.busy');
  return machine.worker.kind === 'comfyui'
    ? comfyStatusLabel(machine.comfyStatus)
    : t('machinesPage.online');
}

export function machineOption(machine: Machine) {
  return {
    value: machine.id,
    label: `${machine.name} · ${statusLabel(machine)}`,
    disabled: !machine.online,
  };
}
