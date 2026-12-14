import type { ReactNode, Ref } from 'react';
import { Cross2Icon } from '@radix-ui/react-icons';
import { IconButton } from '@comfyshop/ui';
import { t } from '../../../app/i18n';
import { usePanelWidth } from './width';

export type AssistantFrameProps = {
  hidden: boolean;
  close: () => void;
  headingRef?: Ref<HTMLHeadingElement>;
};

export function AssistantFrame({
  hidden,
  close,
  headingRef,
  busy,
  title,
  actions,
  children,
}: AssistantFrameProps & {
  busy?: boolean;
  title?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  const { pixels, handle } = usePanelWidth();
  return (
    <aside
      id="tv-canvas-assistant"
      className="tv-assistant"
      aria-label={t('tv.assistant')}
      aria-busy={busy}
      hidden={hidden}
      style={{ width: pixels }}
    >
      {handle}
      <header className="tv-locator-header">
        <h2 ref={headingRef} tabIndex={-1}>
          {title ?? t('tv.assistant')}
        </h2>
        {actions}
        <IconButton label={t('common.close')} onClick={close}>
          <Cross2Icon />
        </IconButton>
      </header>
      {children ?? <span role="status">{t('common.loading')}</span>}
    </aside>
  );
}
