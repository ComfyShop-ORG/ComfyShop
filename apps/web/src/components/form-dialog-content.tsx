import type { ReactNode, RefObject } from 'react';
import { Dialog, DialogClose, DialogContent } from '@comfyshop/ui';
import { t } from '../app/i18n';
import { focusOverlayOnOpen, restoreFocusOnClose } from './use-dialog-focus';

/** 登录、确认邮箱和连接工作机在同一弹框内切换步骤，表单提示变化时保持标题位置。 */
export function FormDialogContent({
  title,
  icon,
  size = 'compact',
  busy,
  reason,
  error,
  firstField,
  restoreFocus,
  onSubmit,
  children,
  footer,
}: {
  title: string;
  icon: ReactNode;
  size?: 'compact' | 'form';
  busy: boolean;
  reason?: string;
  error?: string;
  firstField?: RefObject<HTMLInputElement | null>;
  restoreFocus?: () => void;
  onSubmit: () => void | Promise<void>;
  children: ReactNode;
  footer: ReactNode;
}) {
  return (
    <DialogContent
      size={size}
      placement="top"
      className="form-dialog"
      onOpenAutoFocus={(event) => {
        if (firstField?.current) focusOverlayOnOpen(event, firstField.current);
      }}
      onCloseAutoFocus={restoreFocusOnClose(restoreFocus)}
    >
      <header className="form-dialog-heading">
        {icon}
        <Dialog.Title>{title}</Dialog.Title>
        <DialogClose label={t('common.close')} disabled={busy} />
      </header>
      {reason && <p className="form-hint form-dialog-reason">{reason}</p>}
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) void onSubmit();
        }}
      >
        {children}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">{footer}</div>
      </form>
    </DialogContent>
  );
}
