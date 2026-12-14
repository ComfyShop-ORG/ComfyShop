import { useState } from 'react';
import { t } from '../../app/i18n.ts';
import { Checkbox, Field, Input, RadioGroup, RangeSlider, Select, Switch } from '@comfyshop/ui';
import type { InputValue } from '@comfyshop/api-client';
import { unavailableChoice } from './parameter-layout';
import type { ParameterRow } from './parameter-layout';
import { PromptEditor } from './prompt-editor';
import type { PromptBindings, PromptOption } from './prompt-references';

export type ParameterPromptOptions = {
  options: readonly PromptOption[];
  bindings?: PromptBindings;
  onChange: (text: string, references: PromptBindings) => void;
};

export function ParameterValueField({
  field,
  id = `input-${field.id}`,
  help,
  value,
  issueId,
  prompt,
  disabled = false,
  onChange,
}: {
  field: ParameterRow;
  id?: string;
  help?: string;
  value: InputValue;
  issueId?: string;
  prompt?: ParameterPromptOptions;
  disabled?: boolean;
  onChange: (value: InputValue) => void;
}) {
  // 旧值可能需要临时用输入框显示。编辑结束后再切回配置的控件，以免中途丢失光标。
  const [focusedEditor, setFocusedEditor] = useState<'number' | 'textarea'>();
  const mode = field.control && field.controls?.options.includes(field.control) && field.control;
  const detail = !field.primary ? field.nodeTitle : undefined;
  const slider = mode === 'slider' && field.controls?.slider;
  if (slider && focusedEditor !== 'number' && typeof value === 'number') {
    const { minimum, maximum, step, scale } = slider;
    const position = Math.round(value * scale);
    if (
      position / scale === value &&
      position >= minimum &&
      position <= maximum &&
      (position - minimum) % step === 0
    ) {
      return (
        <RangeSlider
          id={id}
          label={field.label}
          detail={detail ? `${detail} · ${value}` : String(value)}
          help={help}
          disabled={disabled}
          min={minimum}
          max={maximum}
          step={step}
          value={position}
          thumbProps={{
            'aria-valuemin': minimum / scale,
            'aria-valuemax': maximum / scale,
            'aria-valuenow': value,
            'aria-invalid': issueId ? true : undefined,
            'aria-describedby': issueId,
          }}
          onValueChange={(next) => onChange(next / scale)}
        />
      );
    }
  }
  let control;
  if (field.kind === 'boolean') {
    const BooleanControl = mode === 'checkbox' ? Checkbox : Switch;
    control = (
      <BooleanControl
        id={id}
        disabled={disabled}
        checked={value === true}
        onCheckedChange={(checked) => onChange(checked === true)}
        aria-label={field.label}
      />
    );
  } else if (field.kind === 'choice') {
    const encode = (choice: InputValue) => JSON.stringify(choice);
    const labels = field.presentation?.choiceLabels ?? {};
    const options = field.choices.map((choice) => ({
      value: encode(choice),
      label:
        typeof choice === 'string' && Object.hasOwn(labels, choice)
          ? labels[choice]
          : choice === ''
            ? t('recordedInputs.notSet')
            : String(choice),
      disabled: false,
    }));
    const selected = encode(value);
    if (!options.some((option) => option.value === selected)) {
      const runtimeChoice = field.runtimeChoice && typeof value === 'string';
      options.unshift({
        value: selected,
        label: runtimeChoice
          ? value || t('recordedInputs.notSet')
          : t(
              'parameterValueField.unavailable',
              value !== null && typeof value === 'object'
                ? t('runParameterDialog.assets')
                : String(value),
            ),
        disabled: !runtimeChoice && mode === 'radio',
      });
    }
    const ChoiceControl = mode === 'radio' ? RadioGroup : Select;
    control = (
      <ChoiceControl
        id={id}
        label={field.label}
        disabled={disabled}
        aria-invalid={issueId ? true : undefined}
        aria-describedby={issueId}
        value={selected}
        onValueChange={(next) => onChange(JSON.parse(next) as InputValue)}
        options={options}
      />
    );
  } else if (field.kind === 'number' || field.kind === 'integer')
    control = (
      <Input
        id={id}
        disabled={disabled}
        type={field.integerAsString ? 'text' : 'number'}
        aria-invalid={issueId ? true : undefined}
        aria-describedby={issueId}
        inputMode={field.kind === 'integer' ? 'numeric' : 'decimal'}
        value={typeof value === 'number' || typeof value === 'string' ? value : ''}
        min={field.minimum ?? undefined}
        max={field.maximum ?? undefined}
        step={field.step ?? (field.kind === 'integer' ? 1 : 'any')}
        onFocus={() => setFocusedEditor('number')}
        onBlur={() => setFocusedEditor(undefined)}
        onChange={(event) =>
          onChange(
            field.integerAsString || event.target.value === ''
              ? event.target.value
              : Number(event.target.value),
          )
        }
      />
    );
  else {
    const multiline =
      mode === 'textarea' ||
      (mode === 'text'
        ? focusedEditor === 'textarea' || (typeof value === 'string' && /[\r\n]/.test(value))
        : field.multiline);
    const text = typeof value === 'string' ? value : '';
    control =
      multiline ||
      field.multiline ||
      field.positivePrompt ||
      prompt ||
      field.inputName === 'negative_prompt' ||
      field.inputName === 'system_prompt' ? (
        <PromptEditor
          id={id}
          label={field.label}
          disabled={disabled}
          issueId={issueId}
          value={text}
          maxLength={field.maxLength ?? undefined}
          singleLine={mode === 'text' && !multiline}
          onFocus={multiline ? () => setFocusedEditor('textarea') : undefined}
          onBlur={() => setFocusedEditor(undefined)}
          options={prompt?.options}
          bindings={prompt?.bindings}
          onChange={prompt?.onChange ?? onChange}
        />
      ) : (
        <Input
          id={id}
          disabled={disabled}
          value={text}
          onChange={(event) => onChange(event.target.value)}
        />
      );
  }
  return (
    <Field
      label={field.label}
      htmlFor={mode === 'radio' ? undefined : id}
      detail={detail}
      help={help}
      helpLabel={t('common.fieldHelp', field.label)}
    >
      {control}
      {!issueId && unavailableChoice(field, value) && (
        <p className="form-error" role="alert">
          {t('parameterValueField.thisOptionIsUnavailableOnThe')}
        </p>
      )}
    </Field>
  );
}
