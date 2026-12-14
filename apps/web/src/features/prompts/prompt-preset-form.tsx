import { useId, useRef, useState } from 'react';
import { BookmarkIcon } from '@radix-ui/react-icons';
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DismissibleDialog,
  Field,
  IconButton,
  Input,
  TextArea,
} from '@comfyshop/ui';
import { restoreFocusOnClose } from '../../components/use-dialog-focus';
import type { PromptPreset } from '@comfyshop/api-client';
import { t } from '../../app/i18n';
import { useWorkspace } from '../../app/use-workspace';
import { DialogActions } from '../../components/dialog-actions';
import { useNotify } from '../../components/notify';
import { useAction } from '../../components/use-action';
import { maxTextLength } from '../../data/read-text-material';
import { usePromptLibrary } from './use-prompt-library';

export function SavePromptButton({ content, disabled }: { content: string; disabled?: boolean }) {
  const { state, canEditWorkspace } = useWorkspace();
  const [saving, setSaving] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  if (!state.userId || !canEditWorkspace) return null;
  return (
    <>
      <IconButton
        ref={button}
        label={t('prompts.save')}
        disabled={disabled || !content.trim()}
        onClick={() => setSaving(true)}
      >
        <BookmarkIcon />
      </IconButton>
      {saving && (
        <PromptPresetForm
          content={content}
          onClose={() => setSaving(false)}
          restoreFocus={() => button.current?.focus({ preventScroll: true })}
        />
      )}
    </>
  );
}

export function PromptPresetForm({
  preset,
  content,
  copy,
  onClose,
  restoreFocus,
  onSaved,
}: {
  preset?: PromptPreset;
  content?: string;
  copy?: boolean;
  onClose: () => void;
  restoreFocus: () => void;
  onSaved?: (saved: PromptPreset) => void;
}) {
  const { api, refresh, workspaceTeam } = usePromptLibrary();
  const { busy, error, run } = useAction();
  const notify = useNotify();
  const id = useId();
  const [name, setName] = useState(preset?.name ?? '');
  const [category, setCategory] = useState(preset?.category ?? '');
  const [text, setText] = useState(content ?? preset?.content ?? '');
  const edit = preset && !copy;
  const disabled = busy || !name.trim() || !text.trim() || text.length > maxTextLength;
  async function save() {
    const body = { name: name.trim(), category: category.trim(), content: text.trim() };
    const result = edit ? await api.editPrompt(preset.id, body) : await api.createPrompt(body);
    refresh();
    notify(t('prompts.saved'));
    onSaved?.(result);
    onClose();
  }

  return (
    <DismissibleDialog onClose={onClose} busy={busy}>
      <DialogContent
        size="form"
        aria-describedby={undefined}
        onCloseAutoFocus={restoreFocusOnClose(restoreFocus)}
      >
        <form
          className="project-form"
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (!disabled) void run(save);
          }}
        >
          <div className="compact-dialog-heading">
            <Dialog.Title>
              {t(
                edit
                  ? 'prompts.edit'
                  : copy
                    ? 'prompts.duplicate'
                    : content
                      ? 'prompts.save'
                      : 'prompts.create',
              )}
            </Dialog.Title>
            <DialogClose label={t('common.close')} disabled={busy} />
          </div>
          {workspaceTeam && <p className="form-hint">{t('prompts.shared', workspaceTeam.name)}</p>}
          <div className="prompt-form-fields">
            <Field htmlFor={id} label={t('prompts.name')}>
              <Input
                id={id}
                required
                maxLength={80}
                disabled={busy}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <Field htmlFor={id + '-category'} label={t('common.category')}>
              <Input
                id={id + '-category'}
                maxLength={40}
                disabled={busy}
                value={category}
                onChange={(event) => setCategory(event.target.value)}
              />
            </Field>
          </div>
          <Field
            htmlFor={id + '-content'}
            label={t('prompts.content')}
            detail={t('promptEditor.count', text.length, maxTextLength)}
          >
            <TextArea
              id={id + '-content'}
              required
              rows={8}
              maxLength={maxTextLength}
              disabled={busy}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          </Field>
          <p className="form-hint">{t('prompts.variables', '{{' + t('prompts.subject') + '}}')}</p>
          <DialogActions busy={busy} error={error}>
            <Button type="submit" variant="primary" disabled={disabled}>
              {t('machinesPage.save')}
            </Button>
          </DialogActions>
        </form>
      </DialogContent>
    </DismissibleDialog>
  );
}
