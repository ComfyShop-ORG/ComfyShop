import { useCallback, useContext, useState, type ComponentProps } from 'react';
import { createPortal } from 'react-dom';
import { ScopedWorkspace } from '../../web/src/app/workspace-scope';
import MachinesPage from '../../web/src/features/machines/machines-page';
import { LocalComfy } from './local-comfy';
import './machines-page.css';

export default function DesktopMachinesPage(props: ComponentProps<typeof MachinesPage>) {
  const scoped = useContext(ScopedWorkspace);
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null);
  // 共享工作机页没有扩展操作的插槽，桌面端沿用 PageToolbar 的挂载方式。
  const findToolbar = useCallback((page: HTMLDivElement | null) => {
    setToolbar(page?.querySelector<HTMLElement>('.section-heading.page-toolbar') ?? null);
  }, []);
  return (
    <div className="desktop-machines" ref={findToolbar}>
      <MachinesPage {...props} />
      {!scoped && toolbar && createPortal(<LocalComfy />, toolbar)}
    </div>
  );
}
