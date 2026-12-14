/** 共享界面控件，以原生表单元素和 Radix 组合提供样式、键盘行为及焦点管理。 */
import {
  createContext,
  forwardRef,
  useContext,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  TextareaHTMLAttributes,
  ComponentPropsWithoutRef,
  ReactNode,
} from 'react';
import {
  AlertDialog,
  Dialog,
  Tabs,
  Select as SelectPrimitive,
  Slider,
  Checkbox as CheckboxPrimitive,
  RadioGroup as RadioGroupPrimitive,
  Collapsible,
  ToggleGroup,
  Tooltip,
  Toast,
  DropdownMenu,
  Popover,
  Progress,
  Slot,
  Switch as SwitchPrimitive,
  VisuallyHidden,
} from 'radix-ui';
import {
  CaretSortIcon,
  CheckIcon,
  ChevronDownIcon,
  Cross2Icon,
  MagnifyingGlassIcon,
  MixerHorizontalIcon,
  QuestionMarkCircledIcon,
} from '@radix-ui/react-icons';

import brandMark from '@comfyshop/tokens/brand/comfyshop-logo.svg?no-inline';
import brandWordmark from '@comfyshop/tokens/brand/comfyshop-wordmark.svg?no-inline';
import { useClosingContent } from './use-closing-content';

export {
  useClosingContent,
  Slider,
  AlertDialog,
  Dialog,
  Tabs,
  Collapsible,
  ToggleGroup,
  Tooltip,
  Toast,
  DropdownMenu,
  Popover,
};
/** @public 保留的共享基础组件。 */
export { VisuallyHidden };
const cx = (...names: Array<string | false | undefined>) => names.filter(Boolean).join(' ');
const controlSizes = {
  normal: undefined,
  small: 'ui-control--small',
  large: 'ui-control--large',
} as const;
type ControlSize = keyof typeof controlSizes;

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: ControlSize;
  asChild?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'normal', asChild, className, type = 'button', ...props },
  ref,
) {
  const Element = asChild ? Slot.Root : 'button';
  return (
    <Element
      ref={ref}
      type={asChild ? undefined : type}
      className={cx(
        'ui-control',
        'ui-button',
        `ui-button--${variant}`,
        controlSizes[size],
        className,
      )}
      {...props}
    />
  );
});

export const IconButton = forwardRef<
  HTMLButtonElement,
  ButtonProps & { label: string; tooltip?: string; responsiveLabel?: boolean }
>(function IconButton(
  {
    label,
    tooltip = label,
    responsiveLabel = false,
    size = responsiveLabel ? 'normal' : 'small',
    variant = responsiveLabel ? 'secondary' : 'ghost',
    className,
    children,
    ...props
  },
  ref,
) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger
        asChild
        onFocus={(event) => {
          // 弹框打开和关闭时会自动移动焦点。鼠标操作沿用悬停触发提示。
          if (event.currentTarget.closest('[data-pointer-focus]')) event.preventDefault();
        }}
      >
        <Button
          ref={ref}
          variant={variant}
          size={size}
          aria-label={label}
          className={cx(responsiveLabel ? 'ui-toolbar-action' : 'ui-icon-button', className)}
          {...props}
        >
          <Slot.Slottable>{children}</Slot.Slottable>
          {responsiveLabel && <span className="ui-toolbar-label">{label}</span>}
        </Button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className="ui-tooltip" sideOffset={8}>
          {tooltip}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
});

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  function Input({ className, ...props }, ref) {
    return <input ref={ref} className={cx('ui-control', 'ui-input', className)} {...props} />;
  },
);

type SearchFieldProps = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'type' | 'value' | 'defaultValue' | 'onChange'
> & {
  value: string;
  onValueChange: (value: string) => void;
  clearLabel: string;
};

export const SearchField = forwardRef<HTMLInputElement, SearchFieldProps>(function SearchField(
  { className, value, onValueChange, clearLabel, disabled, readOnly, ...props },
  ref,
) {
  const input = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => input.current!, []);

  return (
    <div className={cx('ui-search-field', className)}>
      <MagnifyingGlassIcon aria-hidden="true" />
      <Input
        autoComplete="off"
        {...props}
        ref={input}
        type="search"
        value={value}
        disabled={disabled}
        readOnly={readOnly}
        onChange={(event) => onValueChange(event.currentTarget.value)}
      />
      {value && !disabled && !readOnly && (
        <IconButton
          label={clearLabel}
          size="normal"
          onClick={() => {
            onValueChange('');
            input.current?.focus();
          }}
        >
          <Cross2Icon aria-hidden="true" />
        </IconButton>
      )}
    </div>
  );
});

export const Disclosure = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof Collapsible.Root> & { label: string }
>(function Disclosure({ label, children, ...props }, ref) {
  return (
    <Collapsible.Root ref={ref} {...props}>
      <Collapsible.Trigger asChild>
        <Button variant="ghost" className="ui-disclosure-trigger">
          <span>{label}</span>
          <ChevronDownIcon aria-hidden="true" />
        </Button>
      </Collapsible.Trigger>
      <Collapsible.Content className="ui-collapsible ui-disclosure-content">
        {children}
      </Collapsible.Content>
    </Collapsible.Root>
  );
});

export const TextArea = forwardRef<
  HTMLTextAreaElement,
  TextareaHTMLAttributes<HTMLTextAreaElement>
>(function TextArea({ className, ...props }, ref) {
  return <textarea ref={ref} className={cx('ui-input', 'ui-textarea', className)} {...props} />;
});

/**
 * 字段名旁的问号。点击或轻触打开说明，触屏同样可用；鼠标悬停和键盘聚焦也会打开。
 * 说明同时作为按钮的描述提供给读屏软件。打开和关闭都不移动焦点，划过问号不会打断输入。
 */
export function FieldHelp({ label, help }: { label: string; help: string }) {
  const [open, setOpen] = useState(false);
  // 由悬停或键盘聚焦打开时为真：随后的点击保持打开，移开或失焦时随之关闭。
  const [passive, setPassive] = useState(false);
  const descriptionId = useId();
  function show() {
    if (open) return;
    setPassive(true);
    setOpen(true);
  }
  function hide() {
    if (!passive) return;
    setPassive(false);
    setOpen(false);
  }
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setPassive(false);
        setOpen(next);
      }}
    >
      <Popover.Trigger asChild>
        <Button
          variant="ghost"
          aria-label={label}
          aria-describedby={descriptionId}
          className="ui-icon-button ui-field-help"
          onPointerEnter={(event) => {
            if (event.pointerType === 'mouse') show();
          }}
          onPointerLeave={(event) => {
            if (event.pointerType === 'mouse') hide();
          }}
          onFocus={(event) => {
            if (event.currentTarget.matches(':focus-visible')) show();
          }}
          onBlur={hide}
          onClick={(event) => {
            if (!passive) return;
            event.preventDefault();
            setPassive(false);
          }}
        >
          <QuestionMarkCircledIcon />
        </Button>
      </Popover.Trigger>
      <VisuallyHidden.Root id={descriptionId}>{help}</VisuallyHidden.Root>
      <Popover.Portal>
        <Popover.Content
          // 只显示文字说明，不是需要操作的弹层：不算作打开的弹框，也不抢焦点。
          role="tooltip"
          className="ui-tooltip ui-help"
          // 文案覆盖相邻控件时，点击仍交给该控件。
          style={{ pointerEvents: 'none' }}
          sideOffset={8}
          // 与页面两侧的留白一致，窄屏上不贴着屏幕边缘。
          collisionPadding={16}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          {help}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function Field({
  label,
  htmlFor,
  children,
  detail,
  help,
  helpLabel = `${label}提示`,
}: {
  label: string;
  htmlFor?: string;
  children: ReactNode;
  detail?: ReactNode;
  help?: string;
  helpLabel?: string;
}) {
  return (
    <div className="ui-field">
      <div className="ui-field-heading">
        {help ? (
          <div className="ui-field-label">
            <label htmlFor={htmlFor}>{label}</label>
            <FieldHelp label={helpLabel} help={help} />
          </div>
        ) : (
          <label htmlFor={htmlFor}>{label}</label>
        )}
        {detail && <span>{detail}</span>}
      </div>
      {children}
    </div>
  );
}

export const FileInput = forwardRef<
  HTMLInputElement,
  Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & {
    children: ReactNode;
    variant?: 'dropzone' | 'inline';
  }
>(function FileInput({ children, className, variant = 'dropzone', ...props }, ref) {
  // 文件拖到控件上方时高亮。放下后由原生文件输入接收，触发同一个 onChange。
  const [dragging, setDragging] = useState(false);
  return (
    <label
      className={cx(
        'ui-control',
        'ui-file',
        variant === 'dropzone' && 'ui-file--dropzone',
        className,
      )}
      data-dragging={dragging}
      onDragEnter={() => setDragging(true)}
      onDragLeave={() => setDragging(false)}
      onDrop={() => setDragging(false)}
    >
      <input {...props} type="file" ref={ref} />
      {children}
    </label>
  );
});

const DialogMount = createContext<((mounted: boolean) => void) | undefined>(undefined);

const DialogSurface = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<'div'> & { asChild?: boolean; 'data-state'?: 'open' | 'closed' }
>(function DialogSurface({ asChild, children, inert, ...props }, ref) {
  const report = useContext(DialogMount);
  useLayoutEffect(() => {
    report?.(true);
    return () => report?.(false);
  }, [report]);
  // 内层弹框独立开合，不向外层报告挂载状态。
  const Surface = asChild ? Slot.Root : 'div';
  return (
    <DialogMount value={undefined}>
      <Surface {...props} ref={ref} inert={inert || props['data-state'] === 'closed' || undefined}>
        {children}
      </Surface>
    </DialogMount>
  );
});

/** 父级用路由或选中项控制挂载时，先交给 Radix 关闭，再通知父级移除弹框。 */
export function DismissibleDialog({
  children,
  onClose,
  onBack,
  busy = false,
}: {
  children: ReactNode;
  onClose: () => void;
  /** 有内部详情时先返回上一层视图，保留外层弹框。 */
  onBack?: () => void;
  busy?: boolean;
}) {
  const [open, setOpen] = useState(true);
  const [mounted, setMounted] = useState(false);
  const finish = useEffectEvent(onClose);
  useLayoutEffect(() => {
    if (!open && !mounted) finish();
  }, [open, mounted]);
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        if (!next && onBack) onBack();
        else setOpen(next);
      }}
    >
      <DialogMount value={setMounted}>{children}</DialogMount>
    </Dialog.Root>
  );
}

/** 条件挂载的表单保留最后一次打开的内容，直到 Radix 结束退出并交还焦点。 */
export function DialogPresence({ children }: { children: ReactNode }) {
  const [mounted, setMounted] = useState(false);
  const [content, clear] = useClosingContent(children || null);
  if (!children && !mounted && content != null) clear();
  return <DialogMount value={setMounted}>{content}</DialogMount>;
}

/** 统一弹框遮罩与内容层。嵌套弹框的遮罩盖住前一层弹框。 */
export const DialogContent = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof Dialog.Content> & {
    size?: 'compact' | 'form';
    placement?: 'top' | 'center';
  }
>(function DialogContent({ asChild, className, children, size, placement, ...props }, ref) {
  return (
    <Dialog.Portal>
      <Dialog.Overlay className="ui-overlay" />
      <Dialog.Content
        asChild
        ref={ref}
        className={cx(
          'ui-dialog',
          size && `ui-dialog--${size}`,
          placement === 'top' && 'ui-dialog--top',
          className,
        )}
        {...props}
      >
        <DialogSurface asChild={asChild}>{children}</DialogSurface>
      </Dialog.Content>
    </Dialog.Portal>
  );
});

export const DialogClose = forwardRef<HTMLButtonElement, ButtonProps & { label?: string }>(
  function DialogClose({ className, label = '关闭', size = 'normal', ...props }, ref) {
    return (
      <Dialog.Close asChild>
        <IconButton ref={ref} label={label} size={size} className={className} {...props}>
          <Cross2Icon />
        </IconButton>
      </Dialog.Close>
    );
  },
);

export const AlertDialogContent = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof AlertDialog.Content>
>(function AlertDialogContent({ asChild, className, children, ...props }, ref) {
  return (
    <AlertDialog.Portal>
      <AlertDialog.Overlay className="ui-overlay" />
      <AlertDialog.Content
        asChild
        ref={ref}
        className={cx('ui-dialog', 'ui-dialog--compact', className)}
        {...props}
      >
        <DialogSurface asChild={asChild}>{children}</DialogSurface>
      </AlertDialog.Content>
    </AlertDialog.Portal>
  );
});

type ChoiceOption = { value: string; label: string; disabled?: boolean };

type SelectProps = Omit<ComponentPropsWithoutRef<typeof SelectPrimitive.Root>, 'children'> & {
  label: string;
  menuHint?: string;
  compactFilter?: boolean | 'sort';
  options: ReadonlyArray<ChoiceOption & { description?: string }>;
  size?: ControlSize;
  variant?: 'secondary' | 'ghost';
  id?: string;
  className?: string;
  placeholder?: string;
  triggerProps?: Omit<
    ComponentPropsWithoutRef<typeof SelectPrimitive.Trigger>,
    'children' | 'id' | 'className'
  >;
};

export const SelectTrigger = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & Pick<SelectProps, 'size' | 'variant'>
>(function SelectTrigger(
  { size = 'normal', variant = 'secondary', className, type = 'button', ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cx(
        'ui-control',
        'ui-select-trigger',
        controlSizes[size],
        variant === 'ghost' && 'ui-select-trigger--ghost',
        className,
      )}
      {...props}
    />
  );
});

export const Select = forwardRef<HTMLButtonElement, SelectProps>(function Select(
  {
    label,
    menuHint,
    compactFilter,
    options,
    size = 'normal',
    variant = 'secondary',
    id,
    className,
    placeholder,
    triggerProps,
    ...props
  },
  ref,
) {
  const hintId = useId();
  const CompactIcon = compactFilter === 'sort' ? CaretSortIcon : MixerHorizontalIcon;
  return (
    <SelectPrimitive.Root {...props}>
      <SelectPrimitive.Trigger
        {...triggerProps}
        asChild
        id={id}
        aria-label={triggerProps?.['aria-label'] ?? label}
      >
        <SelectTrigger
          ref={ref}
          size={size}
          variant={variant}
          className={cx(compactFilter && 'ui-toolbar-filter', className)}
          title={triggerProps?.title ?? (compactFilter ? label : undefined)}
        >
          <SelectPrimitive.Value placeholder={placeholder} />
          <SelectPrimitive.Icon>
            <ChevronDownIcon />
          </SelectPrimitive.Icon>
          {compactFilter && <CompactIcon className="ui-compact-icon" aria-hidden="true" />}
        </SelectTrigger>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          className="ui-select-content"
          position="popper"
          sideOffset={4}
          collisionPadding={12}
          aria-describedby={menuHint ? hintId : undefined}
        >
          <SelectPrimitive.Viewport>
            {menuHint && (
              <div id={hintId} className="ui-menu-note">
                {menuHint}
              </div>
            )}
            {options.map((option, index) => (
              <SelectPrimitive.Item
                className="ui-select-item"
                key={option.value}
                value={option.value}
                disabled={option.disabled}
                aria-describedby={option.description ? `${hintId}-${index}` : undefined}
              >
                {option.description ? (
                  <span className="ui-select-copy">
                    <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
                    <small id={`${hintId}-${index}`}>{option.description}</small>
                  </span>
                ) : (
                  <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
                )}
                <SelectPrimitive.ItemIndicator>
                  <CheckIcon />
                </SelectPrimitive.ItemIndicator>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
});

export const TabsList = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof Tabs.List>>(
  function TabsList({ className, ...props }, ref) {
    return <Tabs.List ref={ref} className={cx('ui-tab-list', className)} {...props} />;
  },
);

export const RadioGroup = forwardRef<
  HTMLDivElement,
  Omit<ComponentPropsWithoutRef<typeof RadioGroupPrimitive.Root>, 'children'> & {
    label: string;
    options: ReadonlyArray<ChoiceOption & { description?: string; preview?: ReactNode }>;
  }
>(function RadioGroup({ label, options, className, orientation, ...props }, ref) {
  const id = useId();
  return (
    <RadioGroupPrimitive.Root
      ref={ref}
      aria-label={label}
      orientation={orientation}
      className={cx(
        'ui-radio-group',
        orientation === 'vertical' && 'ui-radio-group--vertical',
        className,
      )}
      {...props}
    >
      {options.map((option, index) => (
        <RadioGroupPrimitive.Item
          key={option.value}
          value={option.value}
          disabled={option.disabled}
          aria-label={option.description ? option.label : undefined}
          aria-describedby={option.description ? `${id}-${index}` : undefined}
          className="ui-control ui-radio-item"
        >
          <span className="ui-radio-mark" aria-hidden="true">
            <RadioGroupPrimitive.Indicator asChild>
              <CheckIcon />
            </RadioGroupPrimitive.Indicator>
          </span>
          {option.preview}
          {option.description ? (
            <span className="ui-radio-copy">
              <strong>{option.label}</strong>
              <span id={`${id}-${index}`}>{option.description}</span>
            </span>
          ) : (
            <span>{option.label}</span>
          )}
        </RadioGroupPrimitive.Item>
      ))}
    </RadioGroupPrimitive.Root>
  );
});

type SliderProps = Omit<
  ComponentPropsWithoutRef<typeof Slider.Root>,
  'children' | 'value' | 'defaultValue' | 'onValueChange'
> & {
  label: string;
  value: number;
  onValueChange: (value: number) => void;
  thumbProps?: Omit<ComponentPropsWithoutRef<typeof Slider.Thumb>, 'id' | 'className'>;
  trackContent?: ReactNode;
};

/** 单滑块轨道，不带字段标题。`label` 作为滑块的无障碍名称。 */
export const TrackSlider = forwardRef<HTMLSpanElement, SliderProps>(function TrackSlider(
  {
    label,
    value,
    onValueChange,
    min = 1,
    max = 50,
    step = 1,
    id,
    className,
    thumbProps,
    trackContent,
    ...props
  },
  ref,
) {
  return (
    <Slider.Root
      className={cx('ui-slider', className)}
      min={min}
      max={max}
      step={step}
      value={[value]}
      onValueChange={(values) => onValueChange(values[0])}
      {...props}
    >
      <Slider.Track
        className="ui-slider-track"
        data-track-content={trackContent ? true : undefined}
      >
        {trackContent ?? <Slider.Range className="ui-slider-range" />}
      </Slider.Track>
      <Slider.Thumb
        ref={ref}
        id={id}
        className="ui-slider-thumb"
        aria-label={label}
        {...thumbProps}
      />
    </Slider.Root>
  );
});

export const RangeSlider = forwardRef<
  HTMLSpanElement,
  SliderProps & { detail?: ReactNode; help?: string }
>(function RangeSlider({ label, value, id, detail = value, help, ...props }, ref) {
  const generatedId = useId();
  const thumbId = id ?? generatedId;
  return (
    <Field label={label} htmlFor={thumbId} detail={detail} help={help}>
      <TrackSlider ref={ref} id={thumbId} label={label} value={value} {...props} />
    </Field>
  );
});

export const ProgressBar = forwardRef<
  HTMLDivElement,
  Omit<ComponentPropsWithoutRef<typeof Progress.Root>, 'asChild' | 'children' | 'value'> & {
    value: number | null;
    label: string;
  }
>(function ProgressBar({ value, max = 100, label, className, ...props }, ref) {
  return (
    <Progress.Root
      ref={ref}
      className={cx('ui-progress', className)}
      value={value}
      max={max}
      aria-label={label}
      {...props}
    >
      <Progress.Indicator
        className="ui-progress-indicator"
        style={
          value === null ? undefined : { transform: `translateX(-${100 - (value / max) * 100}%)` }
        }
      />
    </Progress.Root>
  );
});

export const Switch = forwardRef<
  HTMLButtonElement,
  ComponentPropsWithoutRef<typeof SwitchPrimitive.Root>
>(function Switch({ className, ...props }, ref) {
  return (
    <SwitchPrimitive.Root ref={ref} className={cx('ui-switch', className)} {...props}>
      <SwitchPrimitive.Thumb className="ui-switch-thumb" />
    </SwitchPrimitive.Root>
  );
});

export const Checkbox = forwardRef<
  HTMLButtonElement,
  ComponentPropsWithoutRef<typeof CheckboxPrimitive.Root>
>(function Checkbox({ className, ...props }, ref) {
  return (
    <CheckboxPrimitive.Root ref={ref} className={cx('ui-checkbox', className)} {...props}>
      <CheckboxPrimitive.Indicator asChild>
        <CheckIcon aria-hidden="true" />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
});

export function Logo({ wordmark = false }: { wordmark?: boolean }) {
  return (
    <span className={cx('ui-logo', wordmark && 'ui-logo-full')} aria-hidden="true">
      <svg className="ui-logo-mark" viewBox="176 170 648 648">
        <use href={`${brandMark}#glyph`} />
      </svg>
      {wordmark && (
        <svg className="ui-logo-wordmark" viewBox="180 198 1812 338">
          <use href={`${brandWordmark}#glyph`} />
        </svg>
      )}
    </span>
  );
}
