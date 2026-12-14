import { useContext, useId, useLayoutEffect, useState, type RefObject } from 'react';
import { readDisplayPreference, rememberDisplayPreference } from '../../app/display-preferences';
import { useMediaQuery } from '../../app/use-media-query';
import { TvEditorContext } from '../tv/tv-context';

/** 画布共用一个侧栏。编辑器内的侧栏留在当前弹框里，焦点和插入目标都跟随原字段。 */
export function usePromptWindow(trigger: RefObject<HTMLButtonElement | null>) {
  const id = useId();
  const mobile = useMediaQuery('(max-width: 700px)');
  const panel = useContext(TvEditorContext)?.promptPanel;
  const setPanel = panel?.setPanel;
  const inCanvas = panel?.owner === id;
  const [view, setView] = useState<'dialog' | HTMLElement>();
  const docked = !mobile && (inCanvas || view instanceof HTMLElement);

  useLayoutEffect(() => {
    if (!inCanvas) return;
    return () =>
      setPanel?.((current) =>
        typeof current === 'object' && current.id === id ? undefined : current,
      );
  }, [id, inCanvas, setPanel]);

  function show(sidebar: boolean) {
    const button = trigger.current;
    const dialog = button?.closest<HTMLElement>('.workflow-dialog-body, .ui-dialog');
    if (sidebar && !dialog && button && setPanel) {
      setPanel({ id, trigger: button });
      setView(undefined);
    } else {
      if (inCanvas) setPanel?.(undefined);
      setView(sidebar && dialog ? dialog : 'dialog');
    }
  }

  return {
    mobile,
    open: inCanvas || !!view,
    docked,
    startDrag: inCanvas && docked ? panel.startDrag : undefined,
    host: inCanvas ? panel.host : view instanceof HTMLElement ? view : null,
    openLibrary() {
      show(!mobile && readDisplayPreference('promptLibrarySidebar') === 'on');
    },
    toggleDock() {
      rememberDisplayPreference('promptLibrarySidebar', docked ? null : 'on');
      show(!docked);
    },
    close: () => {
      if (inCanvas) setPanel?.(undefined);
      setView(undefined);
    },
  };
}
