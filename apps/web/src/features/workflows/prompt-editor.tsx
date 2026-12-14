import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { FileTextIcon, Link2Icon, SizeIcon } from '@radix-ui/react-icons';
import {
  DialogPresence,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  Disclosure,
  Field,
  IconButton,
  Input,
  Popover,
  TextArea,
} from '@comfyshop/ui';
import { PromptLibraryButton } from '../prompts/prompt-library';
import { SavePromptButton } from '../prompts/prompt-preset-form';
import { promptInsertion } from '../prompts/prompt-template';
import { t } from '../../app/i18n';
import { durationLabel } from '../../components/generation-stage';
import { MediaCardContent } from '../../components/media-cards';
import { useTextPreview } from '../../components/media-preview';
import { restoreFocusOnClose } from '../../components/use-dialog-focus';
import {
  displayPrompt,
  editPromptDisplay,
  joinPrompt,
  promptLength,
  promptMentionLabel,
  promptMentionText,
  promptReferenceName,
  recordPromptEdit,
  referenceMarker,
  replacePromptSelection,
  resolvePromptText,
  restorePromptCaret,
} from './prompt-references';
import type { PromptBindings, PromptEditHistory, PromptOption } from './prompt-references';

type PromptSourceText = { linked?: string; src?: string; fallback?: string };

type Props = {
  id: string;
  label: string;
  value: string;
  onChange: (text: string, bindings: PromptBindings) => void;
  bindings?: PromptBindings;
  options?: readonly PromptOption[];
  source?: PromptSourceText;
  maxLength?: number;
  placeholder?: string;
  disabled?: boolean;
  singleLine?: boolean;
  canvas?: { materials: ReactNode; showLabel: boolean };
  issueId?: string;
  onFocus?: () => void;
  onBlur?: () => void;
};

type EditorProps = Props & { sourceClipped?: boolean; sourceStatus?: string };

export function PromptEditor(props: Props) {
  return props.source?.src ? (
    <RemotePromptEditor {...props} src={props.source.src} />
  ) : (
    <PromptEditorView {...props} />
  );
}

function RemotePromptEditor(props: Props & { src: string }) {
  const preview = useTextPreview(props.src, (props.maxLength ?? 65536) * 4 + 4);
  return (
    <PromptEditorView
      {...props}
      source={{ ...props.source, linked: preview.data?.text }}
      sourceClipped={preview.data?.clipped}
      sourceStatus={
        preview.data
          ? undefined
          : t(preview.isPending ? 'mediaPreview.loadingText' : 'mediaPreview.textUnavailable')
      }
    />
  );
}

function PromptEditorView(props: EditorProps) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <PromptControl {...props} />
      <DialogPresence>
        {open && <ExpandedPrompt {...props} onClose={() => setOpen(false)} />}
      </DialogPresence>
    </Dialog.Root>
  );
}

type Picker = { start: number; end: number; query: string; replace?: string };

function mentionAt(text: string, end: number): Picker | undefined {
  if (end === 0) return;
  const start = text.lastIndexOf('@', end - 1);
  if (start < 0 || /[a-z0-9_.-]/i.test(text[start - 1] ?? '')) return;
  const query = text.slice(start + 1, end);
  if (query.length <= 80 && !/[\s[\]@]/u.test(query)) return { start, end, query };
}

function promptState(
  props: Pick<Props, 'value' | 'bindings' | 'options' | 'source' | 'maxLength'>,
) {
  const { value, bindings, options = [], source, maxLength = 65536 } = props;
  const resolved = resolvePromptText(value, bindings, options);
  const upstream = source?.linked;
  const actual = source
    ? joinPrompt(upstream, resolved.text.trim() ? resolved.text : '') ||
      (source.src ? '' : (source.fallback ?? ''))
    : resolved.text;
  const count = promptLength(actual);
  return { ...resolved, actual, upstream, count, maxLength, tooLong: count > maxLength };
}

function ReferenceSummary({
  name,
  label,
  media,
  text,
}: Pick<PromptOption, 'name' | 'label' | 'media'> & { text?: boolean }) {
  const Icon = text ? FileTextIcon : Link2Icon;
  return (
    <span className="prompt-reference-summary">
      <span className="prompt-reference-thumbnail" aria-hidden="true">
        {media ? <MediaCardContent media={media} width={96} compact /> : <Icon />}
      </span>
      <span className="prompt-reference-label">
        <span>{name}</span>
        <small>
          {media?.durationMs == null ? label : label + ' · ' + durationLabel(media.durationMs)}
        </small>
      </span>
    </span>
  );
}

function ExpandedPrompt(props: EditorProps & { onClose: () => void }) {
  const [value, setValue] = useState(props.value);
  const [bindings, setBindings] = useState(props.bindings ?? {});
  const id = useId();
  const { onClose } = props;
  const state = promptState({ ...props, value, bindings });
  const showActual = !props.sourceStatus && !props.sourceClipped && state.actual !== value;
  return (
    <ExpandedTextDialog
      id={id}
      title={props.label}
      disabled={props.disabled || state.tooLong || props.sourceClipped}
      onApply={() => {
        props.onChange(value, bindings);
        onClose();
      }}
    >
      <PromptControl
        {...props}
        id={id}
        value={value}
        bindings={bindings}
        expanded
        singleLine={false}
        canvas={undefined}
        onChange={(next, refs) => {
          setValue(next);
          setBindings(refs);
        }}
      />
      {props.sourceStatus && (
        <p role="status" className="form-hint">
          {props.sourceStatus}
        </p>
      )}
      {(showActual || !!state.upstream) && (
        <Disclosure
          className="prompt-preview"
          label={t(showActual ? 'promptEditor.actual' : 'promptEditor.upstream')}
        >
          {showActual && <pre tabIndex={0}>{state.actual || t('recordedInputs.emptyText')}</pre>}
          {!!state.upstream && (
            <>
              {showActual && <h3>{t('promptEditor.upstream')}</h3>}
              <pre tabIndex={0}>{state.upstream}</pre>
            </>
          )}
        </Disclosure>
      )}
    </ExpandedTextDialog>
  );
}

/** 提示词和纯文本共用同一层大编辑器，各自管理正文和应用规则。 */
export function ExpandedTextDialog({
  id,
  title,
  children,
  disabled,
  onApply,
  actions,
  footer,
  fullscreen,
  restoreFocus,
}: {
  id: string;
  title: string;
  children: ReactNode;
  disabled?: boolean;
  onApply: () => void;
  actions?: ReactNode;
  footer?: ReactNode;
  fullscreen?: boolean;
  restoreFocus?: () => void;
}) {
  return (
    <DialogContent
      size="form"
      className="prompt-dialog"
      data-fullscreen={fullscreen}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        document.getElementById(id)?.focus({ preventScroll: true });
      }}
      onCloseAutoFocus={restoreFocusOnClose(restoreFocus)}
    >
      <div className="compact-dialog-heading prompt-dialog-heading">
        <Dialog.Title title={title}>{title}</Dialog.Title>
        {actions ?? <DialogClose label={t('common.close')} size="small" />}
      </div>
      <div className="prompt-dialog-body">{children}</div>
      <div className="compact-dialog-footer prompt-dialog-footer">
        {footer}
        <Dialog.Close asChild>
          <Button>{t('deleteButton.cancel')}</Button>
        </Dialog.Close>
        <Button variant="primary" disabled={disabled} onClick={onApply}>
          {t('runParameterDialog.apply')}
        </Button>
      </div>
    </DialogContent>
  );
}

function PromptControl({
  id,
  label,
  value,
  options,
  bindings = {},
  source,
  maxLength,
  placeholder,
  disabled,
  issueId,
  onChange,
  onFocus,
  onBlur,
  expanded = false,
  singleLine,
  sourceClipped,
  sourceStatus,
  canvas,
}: EditorProps & { expanded?: boolean }) {
  const input = useRef<HTMLTextAreaElement | HTMLInputElement>(null);
  const highlight = useRef<HTMLDivElement>(null);
  const editHistory = useRef<PromptEditHistory>({ index: 0, edits: [] });
  const pendingCaret = useRef<{ value: string; position: number }>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const previewAnchor = useRef<HTMLElement>(null);
  const listId = useId();
  const [picker, setPicker] = useState<Picker>();
  const [selected, setSelected] = useState(0);
  const [hoveredMark, setHoveredMark] = useState<number>();
  const state = promptState({ value, bindings, options, source, maxLength });
  const display = displayPrompt(value, state.mentions);
  const highlights = display.mentions.filter(({ option }) => option?.token);
  const preview = highlights[hoveredMark ?? -1];
  useLayoutEffect(() => {
    const caret = pendingCaret.current;
    if (!caret || caret.value !== value) return;
    pendingCaret.current = null;
    input.current?.focus({ preventScroll: true });
    input.current?.setSelectionRange(caret.position, caret.position);
  });
  const highlighted = highlights.length > 0;
  useLayoutEffect(() => {
    const field = input.current;
    const layer = highlight.current;
    if (!field || !layer) return;
    const fit = () => {
      const style = getComputedStyle(field);
      Object.assign(layer.style, {
        top: field.clientTop + 'px',
        left: field.clientLeft + 'px',
        width: field.clientWidth + 'px',
        height: field.clientHeight + 'px',
        font: style.font,
        lineHeight: style.lineHeight,
        letterSpacing: style.letterSpacing,
        padding: style.padding,
      });
      layer.scrollTop = field.scrollTop;
      layer.scrollLeft = field.scrollLeft;
    };
    const resize = new ResizeObserver(fit);
    fit();
    resize.observe(field);
    return () => resize.disconnect();
  }, [highlighted, singleLine]);
  const invalid = state.tooLong || sourceClipped;
  const query = picker?.query.toLowerCase() ?? '';
  const upstream = state.upstream?.trim().slice(0, 96).replace(/\s+/gu, ' ');
  const choices = (options ?? []).filter(
    (option) => option.token || (!picker?.replace && option.revealField),
  );
  const filtered = choices.filter((option) =>
    [option.name, option.label, option.token].join(' ').toLowerCase().includes(query),
  );
  const showCount = !canvas || invalid;
  const mentions = [...state.found].filter(([, option]) => !canvas || !option);
  const active = Math.min(selected, Math.max(0, filtered.length - 1));
  function clearPreview() {
    previewAnchor.current = null;
    setHoveredMark(undefined);
  }
  function previewReference(event: React.PointerEvent<HTMLDivElement>) {
    if (event.pointerType !== 'mouse' || event.buttons || picker || disabled) return;
    const marks = Array.from(highlight.current?.querySelectorAll('mark') ?? []);
    const index = marks.findIndex((mark) =>
      Array.from(mark.getClientRects()).some(
        ({ left, right, top, bottom }) =>
          event.clientX >= left &&
          event.clientX <= right &&
          event.clientY >= top &&
          event.clientY <= bottom,
      ),
    );
    const mark = marks[index] ?? null;
    if (previewAnchor.current === mark) return;
    previewAnchor.current = mark;
    setHoveredMark(mark ? index : undefined);
  }
  function openPicker(next: Picker | undefined) {
    clearPreview();
    setPicker(next);
    setSelected(0);
  }
  function pickerAt(text: string, end: number, raw: string) {
    const next = mentionAt(text, end);
    if (!next) return;
    const current = displayPrompt(raw, resolvePromptText(raw, bindings, options ?? []).mentions);
    if (
      current.mentions.some(
        (mention) => next.start >= mention.displayStart && next.start < mention.displayEnd,
      )
    )
      return;
    return next;
  }
  function choose(option: PromptOption) {
    if (!picker) return;
    const name =
      picker.replace ?? promptReferenceName(option.name, option.label, bindings, option.sourceId);
    const before = /[\da-z]/i.test(display.text[picker.start - 1] ?? '') ? ' ' : '';
    const after = /[\da-z]/i.test(display.text[picker.end] ?? '') ? ' ' : '';
    const insert = option.token ? before + referenceMarker(name) + after : '';
    const patched = replacePromptSelection(display, picker.start, picker.end, insert);
    if (option.token) {
      pendingCaret.current = {
        value: patched,
        position: picker.start + before.length + promptMentionText(name, option).length,
      };
      onChange(patched, { ...bindings, [name]: option.sourceId });
    } else {
      if (patched !== value) onChange(patched, bindings);
      option.revealField?.();
    }
    setPicker(undefined);
  }
  const countId = id + '-count';
  const referenceLabel = t('promptEditor.chooseReference');
  const referenceButton = {
    disabled,
    'aria-haspopup': 'listbox' as const,
    'aria-expanded': !!picker,
    onClick: () => {
      openPicker(
        picker
          ? undefined
          : {
              start: input.current?.selectionStart ?? display.text.length,
              end: input.current?.selectionEnd ?? display.text.length,
              query: '',
            },
      );
    },
  };
  const control = {
    id,
    value: display.text,
    placeholder: canvas
      ? source?.linked?.trim() || sourceStatus || source?.fallback || placeholder
      : placeholder,
    disabled,
    'aria-label': label,
    'aria-controls': picker ? listId : undefined,
    'aria-autocomplete': options ? ('list' as const) : undefined,
    'aria-activedescendant': picker && filtered.length ? listId + '-' + active : undefined,
    'aria-invalid':
      !!issueId || invalid || [...state.found.values()].includes(undefined) || undefined,
    'aria-describedby': [issueId, showCount && countId].filter(Boolean).join(' ') || undefined,
    onFocus,
    onBlur: (event: React.FocusEvent<HTMLTextAreaElement | HTMLInputElement>) => {
      if (canvas) event.currentTarget.scrollTop = 0;
      onBlur?.();
    },
    onScroll: (event: React.UIEvent<HTMLTextAreaElement | HTMLInputElement>) => {
      clearPreview();
      if (highlight.current) {
        highlight.current.scrollTop = event.currentTarget.scrollTop;
        highlight.current.scrollLeft = event.currentTarget.scrollLeft;
      }
    },
    onChange: (event: React.ChangeEvent<HTMLTextAreaElement | HTMLInputElement>) => {
      pendingCaret.current = null;
      const next = event.currentTarget.value;
      const end = event.currentTarget.selectionStart ?? next.length;
      const inputEvent = event.nativeEvent as InputEvent;
      const raw = recordPromptEdit(display, next, end, inputEvent.inputType, editHistory.current);
      if (display.mentions.length && next !== display.text) {
        const view =
          raw === value
            ? display
            : displayPrompt(raw, resolvePromptText(raw, bindings, options ?? []).mentions);
        if (view.text !== next) {
          const caret = restorePromptCaret(next, view.text, end);
          if (caret !== undefined) {
            if (raw === value) {
              event.currentTarget.value = view.text;
              event.currentTarget.setSelectionRange(caret, caret);
              return;
            }
            pendingCaret.current = { value: raw, position: caret };
          }
        }
      }
      onChange(raw, bindings);
      if (options && !inputEvent.isComposing) openPicker(pickerAt(next, end, raw));
    },
    onCompositionEnd: (event: React.CompositionEvent<HTMLTextAreaElement | HTMLInputElement>) => {
      if (options) {
        const next = event.currentTarget.value;
        const end = event.currentTarget.selectionStart ?? next.length;
        openPicker(pickerAt(next, end, editPromptDisplay(display, next, end)));
      }
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) => {
      if (!picker || event.nativeEvent.isComposing || event.defaultPrevented) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (!filtered.length) return;
        event.preventDefault();
        event.stopPropagation();
        const next =
          (active + filtered.length + (event.key === 'ArrowDown' ? 1 : -1)) % filtered.length;
        setSelected(next);
        document.getElementById(listId + '-' + next)?.scrollIntoView({ block: 'nearest' });
      } else if (event.key === 'Enter') {
        if (!filtered[active]) {
          openPicker(undefined);
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        choose(filtered[active]);
      }
    },
  };
  const count = showCount && (
    <span className={invalid ? 'form-error' : 'form-hint'} id={countId}>
      {t(invalid ? 'promptEditor.tooLong' : 'promptEditor.count', state.count, state.maxLength)}
    </span>
  );
  const actions = (
    <div className="prompt-editor-actions">
      <PromptLibraryButton
        disabled={disabled}
        restoreFocus={() => input.current?.focus({ preventScroll: true })}
        onApply={(content, mode) => {
          const field = input.current;
          if (!field || disabled) throw new Error(t('app.theActionFailed'));
          const { start, end, text } = promptInsertion(field, content, mode);
          const next = replacePromptSelection(display, start, end, text);
          const resolved = promptState({ value: next, bindings, options, source, maxLength });
          if (resolved.tooLong)
            throw new Error(t('promptEditor.tooLong', resolved.count, resolved.maxLength));
          openPicker(undefined);
          pendingCaret.current = { value: next, position: start + text.length };
          onChange(next, bindings);
        }}
      />
      {value.trim() && (
        <SavePromptButton
          disabled={disabled}
          content={state.mentions.reduceRight(
            (text, mention) =>
              text.slice(0, mention.start) + '{{' + mention.name + '}}' + text.slice(mention.end),
            value,
          )}
        />
      )}
      {options && (
        <Popover.Anchor asChild>
          {expanded ? (
            <Button
              size="small"
              variant="ghost"
              className="prompt-reference-trigger"
              {...referenceButton}
            >
              <span aria-hidden="true">@</span>
              {referenceLabel}
            </Button>
          ) : (
            <IconButton size="small" label={referenceLabel} {...referenceButton}>
              @
            </IconButton>
          )}
        </Popover.Anchor>
      )}
      {!expanded && (
        <Dialog.Trigger asChild>
          <IconButton
            size="small"
            label={t('promptEditor.expand')}
            disabled={disabled}
            onClick={() => openPicker(undefined)}
          >
            <SizeIcon />
          </IconButton>
        </Dialog.Trigger>
      )}
      {!canvas && count}
    </div>
  );
  const inputBox = (
    <div
      className="prompt-input"
      data-highlighted={highlighted || undefined}
      onPointerMove={previewReference}
      onPointerLeave={clearPreview}
      onPointerDown={clearPreview}
    >
      {highlighted && (
        <div
          className="prompt-input-highlight"
          ref={highlight}
          aria-hidden="true"
          data-single-line={singleLine || undefined}
        >
          {highlights.map(({ displayStart, displayEnd, start }, index) => (
            <span key={start}>
              {display.text.slice(highlights[index - 1]?.displayEnd ?? 0, displayStart)}
              <mark>{display.text.slice(displayStart, displayEnd)}</mark>
            </span>
          ))}
          {display.text.slice(highlights.at(-1)?.displayEnd)}
          {display.text.endsWith('\n') && '\u200b'}
        </div>
      )}
      {canvas && !CSS.supports('field-sizing', 'content') && (
        <span className="ui-control ui-input ui-textarea prompt-input-sizer" aria-hidden="true">
          {display.text}
          {'\u200b'}
        </span>
      )}
      {singleLine ? (
        <Input
          {...control}
          ref={(element) => {
            input.current = element;
          }}
        />
      ) : (
        <TextArea
          {...control}
          ref={(element) => {
            input.current = element;
          }}
          rows={canvas ? 2 : expanded ? 5 : 3}
        />
      )}
    </div>
  );
  return (
    <Popover.Root
      open={!!picker && !disabled}
      onOpenChange={(open) => !open && setPicker(undefined)}
    >
      <div
        className={expanded ? 'prompt-editor prompt-editor--expanded' : 'prompt-editor'}
        ref={anchor}
      >
        {canvas && (
          <div className="tv-prompt-heading">
            {canvas.materials}
            {actions}
          </div>
        )}
        {canvas?.showLabel ? (
          <Field label={label} htmlFor={id}>
            {inputBox}
          </Field>
        ) : (
          inputBox
        )}
        {preview?.option && (
          <Popover.Root open onOpenChange={(open) => !open && clearPreview()}>
            <Popover.Anchor virtualRef={previewAnchor} />
            <Popover.Portal>
              <Popover.Content
                role="tooltip"
                side="top"
                align="start"
                sideOffset={4}
                collisionPadding={8}
                className="ui-menu prompt-reference-picker prompt-reference-hover"
                onOpenAutoFocus={(event) => event.preventDefault()}
                onCloseAutoFocus={(event) => event.preventDefault()}
              >
                <ReferenceSummary
                  {...preview.option}
                  name={preview.option.filename ?? preview.option.name}
                />
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        )}
        {canvas ? count : actions}
        {mentions.length > 0 && (
          <div className="prompt-editor-references">
            {mentions.map(([name, option]) =>
              option ? (
                <Popover.Root key={name} onOpenChange={(open) => open && openPicker(undefined)}>
                  <Popover.Trigger asChild>
                    <Button size="small" variant="ghost" disabled={disabled}>
                      <Link2Icon />
                      <span>{promptMentionLabel(name, option)}</span>
                    </Button>
                  </Popover.Trigger>
                  <Popover.Portal>
                    <Popover.Content
                      align="start"
                      sideOffset={4}
                      collisionPadding={8}
                      aria-label={promptMentionLabel(name, option)}
                      className="ui-menu prompt-reference-picker"
                    >
                      <ReferenceSummary {...option} name={option.filename ?? option.name} />
                    </Popover.Content>
                  </Popover.Portal>
                </Popover.Root>
              ) : (
                <Button
                  key={name}
                  size="small"
                  variant="secondary"
                  disabled={disabled}
                  onClick={() => {
                    const mention = display.mentions.find((entry) => entry.name === name);
                    if (mention)
                      openPicker({
                        start: mention.displayStart,
                        end: mention.displayEnd,
                        query: '',
                        replace: name,
                      });
                  }}
                >
                  <Link2Icon />
                  <span>{t('promptEditor.rebind', name)}</span>
                </Button>
              ),
            )}
          </div>
        )}
      </div>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className="ui-menu prompt-reference-picker"
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onInteractOutside={(event) => {
            if (anchor.current?.contains(event.target as Node)) event.preventDefault();
          }}
        >
          {upstream && !query && !picker?.replace && (
            <div className="prompt-reference-upstream">
              <ReferenceSummary name={t('promptEditor.upstream')} label={upstream} text />
            </div>
          )}
          <div id={listId} role="listbox" aria-label={referenceLabel}>
            {filtered.map((option, index) => (
              <Button
                key={option.fieldId}
                id={listId + '-' + index}
                role="option"
                aria-selected={active === index}
                variant="ghost"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(option)}
              >
                <ReferenceSummary {...option} />
              </Button>
            ))}
          </div>
          {!filtered.length && (
            <p className="form-hint" role="status">
              {t(
                choices.length
                  ? 'promptEditor.noMatch'
                  : options?.length
                    ? 'promptEditor.noInsertable'
                    : 'promptEditor.noSources',
              )}
            </p>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
