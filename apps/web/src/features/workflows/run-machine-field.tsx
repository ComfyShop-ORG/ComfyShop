import type { ReactNode } from 'react';
import type { Machine } from '@comfyshop/api-client';
import { Field, Select } from '@comfyshop/ui';
import { t } from '../../app/i18n';
import { machineOption } from '../../data/machine-option';

export function RunMachineField({
  id,
  machines,
  machine,
  disabled,
  onValueChange,
  action,
  detail,
  children,
}: {
  id: string;
  machines: readonly Machine[];
  machine?: Machine;
  disabled: boolean;
  onValueChange: (id: string) => void;
  action?: ReactNode;
  detail?: ReactNode;
  children?: ReactNode;
}) {
  const label = t('runForm.workMachineForThisRun');
  const selected = machine?.online ? machine : undefined;
  const select = (
    <Select
      id={id}
      label={label}
      value={selected?.id ?? ''}
      placeholder={t('runForm.selectAnOnlineWorkMachine')}
      options={machines.map(machineOption)}
      triggerProps={{ title: selected?.name }}
      // 上传素材期间切换工作机会重建参数表单，正在上传的文件会丢失。
      disabled={disabled || !machines.length}
      onValueChange={onValueChange}
    />
  );
  return (
    <Field label={label} htmlFor={id} detail={detail}>
      {action ? (
        <div className="field-with-action">
          {select}
          {action}
        </div>
      ) : (
        select
      )}
      {children}
    </Field>
  );
}
