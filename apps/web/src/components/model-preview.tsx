import { t } from '../app/i18n.ts';
import { useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { Ref } from 'react';
export type ModelView = { reset: () => void };

export default function ModelPreview({
  src,
  name,
  ref,
}: {
  src: string;
  name: string;
  ref?: Ref<ModelView>;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const view = useRef<ModelView | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  useImperativeHandle(
    status === 'ready' ? ref : undefined,
    () => ({ reset: () => view.current?.reset() }),
    [],
  );
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const controller = new AbortController();
    async function readModel() {
      const response = await fetch(src, { signal: controller.signal, credentials: 'same-origin' });
      if (!response.ok) throw new Error(t('modelPreview.couldNotLoadTheModel'));
      return response.arrayBuffer();
    }

    // 首次预览时同时读取模型和渲染器，关闭弹框会取消读取并释放场景。
    async function preview(surface: HTMLCanvasElement) {
      const [{ renderModel }, buffer] = await Promise.all([
        import('./model-renderer'),
        readModel(),
      ]);
      if (controller.signal.aborted) return;
      const model = await renderModel(surface, buffer, controller.signal);
      if (model && !controller.signal.aborted) {
        view.current = model;
        setStatus('ready');
      }
    }
    void preview(element).catch(() => {
      if (controller.signal.aborted) return;
      controller.abort();
      setStatus('failed');
    });
    return () => {
      controller.abort();
      view.current = null;
    };
  }, [src]);

  return (
    <>
      <canvas
        ref={canvas}
        tabIndex={0}
        aria-label={name}
        aria-busy={status === 'loading'}
        hidden={status === 'failed'}
      />
      {status === 'loading' && <span role="status">{t('mediaPreview.loadingModel')}</span>}
      {status === 'failed' && (
        <span role="status">{t('modelPreview.previewUnavailableDownloadTheOriginalTo')}</span>
      )}
    </>
  );
}
