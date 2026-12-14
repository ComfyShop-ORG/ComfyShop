import { useId, useState } from 'react';
import { Button, Field, Input } from '@comfyshop/ui';
import type { PromptPreset } from '@comfyshop/api-client';
import { useMediaQuery } from '../../app/use-media-query';
import { t } from '../../app/i18n';
import { BrowseDialog } from '../../components/browse-dialog-content';
import { useCollectionNavigation } from '../../components/use-collection-navigation';
import type { CollectionPages } from '../../components/use-collection-navigation';
import { fillPrompt, promptVariables } from './prompt-template';
import type { PromptPlacement } from './prompt-template';

export function PromptPreview({
  items,
  pages,
  canvas,
  restoreFocus,
  onClose,
  onApply,
}: {
  items: PromptPreset[];
  pages?: CollectionPages<PromptPreset>;
  canvas?: boolean;
  restoreFocus: () => void;
  onClose: () => void;
  onApply: (items: PromptPreset[], text: string, placement: PromptPlacement) => void;
}) {
  const mobile = useMediaQuery('(max-width: 700px)');
  const [current, setCurrent] = useState(items);
  const [fullscreen, setFullscreen] = useState(false);
  const navigation = useCollectionNavigation(pages, current[0].id, (item) => setCurrent([item]));
  const title = current.map((item) => item.name).join(' · ');
  return (
    <BrowseDialog
      className="workflow-dialog prompt-preview-dialog"
      itemId={current[0].id}
      title={title}
      navigation={navigation}
      fullscreen={!mobile && fullscreen}
      onToggleFullscreen={mobile ? undefined : () => setFullscreen(!fullscreen)}
      onEscape={() => {
        if (!fullscreen || mobile) return false;
        setFullscreen(false);
        return true;
      }}
      onClose={onClose}
      restoreFocus={restoreFocus}
    >
      <PromptContents
        key={current[0].id}
        content={current.map((item) => item.content).join('\n')}
        canvas={canvas}
        onApply={(text, placement) => onApply(current, text, placement)}
      />
    </BrowseDialog>
  );
}

function PromptContents({
  content,
  canvas,
  onApply,
}: {
  content: string;
  canvas?: boolean;
  onApply: (text: string, placement: PromptPlacement) => void;
}) {
  const id = useId();
  const [values, setValues] = useState(new Map<string, string>());
  const [error, setError] = useState('');
  const names = promptVariables(content);
  const text = fillPrompt(content, values);
  const ready = names.every((name) => values.get(name)?.trim());
  function apply(mode: PromptPlacement) {
    try {
      onApply(text, mode);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('app.theActionFailed'));
    }
  }
  return (
    <>
      <div className="collection-scroll">
        {names.length > 0 && (
          <div className="prompt-variable-fields">
            {names.map((name, index) => (
              <Field key={name} label={name} htmlFor={id + '-' + index}>
                <Input
                  id={id + '-' + index}
                  value={values.get(name) ?? ''}
                  required
                  maxLength={1024}
                  onChange={(event) => {
                    setError('');
                    setValues(new Map(values).set(name, event.target.value));
                  }}
                />
              </Field>
            ))}
          </div>
        )}
        <pre>{text}</pre>
      </div>
      <div className="compact-dialog-footer prompt-preview-footer">
        {error && (
          <span className="form-error" role="alert">
            {error}
          </span>
        )}
        {!canvas && (
          <>
            <Button disabled={!ready} onClick={() => apply('replace')}>
              {t('prompts.replace')}
            </Button>
            <Button disabled={!ready} onClick={() => apply('append')}>
              {t('prompts.append')}
            </Button>
          </>
        )}
        <Button disabled={!ready} variant="primary" onClick={() => apply('insert')}>
          {t(canvas ? 'tv.placeResource' : 'prompts.insert')}
        </Button>
      </div>
    </>
  );
}
