import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, RadioGroup, TextArea } from '@comfyshop/ui';
import { ListBulletIcon, TextAlignLeftIcon } from '@radix-ui/react-icons';
import { t } from '../../app/i18n';
import { maxTextLength, readTextMaterial } from '../../data/read-text-material';
import { EditorShell, type PrepareEdit } from './editor-shell';
import { editedFile, maxParts, splitText, type EditorSession, type EditSource } from './media-edit';

export default function TextEditor({
  source,
  ...destination
}: EditorSession & { source: Extract<EditSource, { kind: 'text' }> }) {
  const [text, setText] = useState(
    source.text && source.text.length > maxTextLength ? undefined : source.text,
  );
  const [mode, setMode] = useState<'lines' | 'paragraphs'>('paragraphs');
  const [selected, setSelected] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    if (source.text !== undefined || !source.src) return;
    const controller = new AbortController();
    void readTextMaterial(source.src, controller.signal)
      .then((body) => {
        if (!controller.signal.aborted) setText(body);
      })
      .catch((cause) => {
        if (!controller.signal.aborted)
          setError(cause instanceof RangeError ? cause.message : t('mediaPreview.textUnavailable'));
      });
    return () => controller.abort();
  }, [source.src, source.text]);
  const parts = useMemo(() => splitText(text ?? '', mode), [text, mode]);
  const tooMany = parts.length > maxParts;
  const current = Math.min(selected, parts.length - 1);
  const prepare = useCallback<PrepareEdit>(
    (saveMode) => {
      const indices = saveMode === 'replace' ? [current] : parts.map((_, i) => i);
      // 多个结果在画布按阅读顺序排列。
      const columns = Math.ceil(Math.sqrt(indices.length));
      return indices.map((index, i) =>
        editedFile(
          new Blob([parts[index]], { type: 'text/plain' }),
          source.filename,
          `${String(index + 1).padStart(2, '0')}.txt`,
          Math.floor(i / columns),
          i % columns,
        ),
      );
    },
    [current, parts, source.filename],
  );
  return (
    <EditorShell
      {...destination}
      loading={text === undefined}
      ready={parts.length > 0 && !tooMany}
      count={parts.length}
      error={
        error ||
        ((source.text?.length ?? 0) > maxTextLength
          ? t('tv.textTooLong')
          : tooMany
            ? t('mediaEdit.tooManyParts', maxParts)
            : '')
      }
      replaceLabel={t(parts.length > 1 ? 'mediaEdit.replacePart' : 'imageEdit.replaceNode')}
      prepare={prepare}
      tools={
        <>
          {(['paragraphs', 'lines'] as const).map((key) => (
            <Button
              key={key}
              size="small"
              variant={key === mode ? 'secondary' : 'ghost'}
              aria-pressed={key === mode}
              onClick={() => {
                setMode(key);
                setSelected(0);
              }}
            >
              {key === 'paragraphs' ? <TextAlignLeftIcon /> : <ListBulletIcon />}
              {t(`mediaEdit.${key}`)}
            </Button>
          ))}
        </>
      }
    >
      {text !== undefined && (
        <div className="media-edit-text">
          <label className="media-edit-text-source">
            {t('mediaEdit.sourceText')}
            <TextArea
              maxLength={maxTextLength}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          </label>
          <section className="media-edit-parts" aria-label={t('mediaEdit.parts', parts.length)}>
            <h3>{t('mediaEdit.parts', parts.length)}</h3>
            {tooMany ? null : destination.canvasTarget && parts.length ? (
              <RadioGroup
                className="media-edit-part-choices"
                label={t('mediaEdit.parts', parts.length)}
                orientation="vertical"
                value={String(current)}
                onValueChange={(v) => setSelected(Number(v))}
                options={parts.map((part, i) => ({ label: part, value: String(i) }))}
              />
            ) : (
              <ol>
                {parts.map((part, i) => (
                  <li key={i}>
                    <span className="media-edit-part">{part}</span>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      )}
    </EditorShell>
  );
}
