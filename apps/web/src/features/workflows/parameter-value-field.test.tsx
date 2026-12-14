import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { Button, RadioGroup, Tooltip } from '@comfyshop/ui';
import { WorkspaceProvider } from '../../app/workspace-provider';
import type { ParameterRow } from './parameter-layout';
import { ParameterValueField } from './parameter-value-field';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// Radix 滑块用 ResizeObserver 测量滑块尺寸。
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

function edit(field: Pick<ParameterRow, 'kind' | 'default' | 'control' | 'controls'>) {
  const row: ParameterRow = {
    id: 'value',
    label: '参数',
    nodeId: 'node',
    nodeTitle: '节点',
    inputName: 'value',
    choices: [],
    acceptedContentTypes: [],
    minimum: null,
    maximum: null,
    step: null,
    multiline: true,
    named: true,
    primary: true,
    integerAsString: false,
    optional: false,
    ...field,
  };
  function Form() {
    const [value, setValue] = useState(row.default);
    return (
      <Tooltip.Provider>
        <ParameterValueField field={row} value={value} onChange={setValue} />
        <Button>下一项</Button>
      </Tooltip.Provider>
    );
  }
  // 提示词库入口依赖当前空间和屏宽。参数编辑测试不请求账号数据。
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  const queries = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  render(
    <QueryClientProvider client={queries}>
      <WorkspaceProvider>
        <Form />
      </WorkspaceProvider>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

test('keeps the numeric editor focused until an off-step value has been fully edited', async () => {
  const user = edit({
    kind: 'number',
    default: 1.25,
    control: 'slider',
    controls: { options: ['slider'], slider: { minimum: 0, maximum: 100, step: 1, scale: 1 } },
  });
  const input = screen.getByRole<HTMLInputElement>('spinbutton', { name: '参数' });
  await user.clear(input);
  await user.keyboard('34');
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe('34');
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '下一项' }));
  expect(screen.getByRole('slider', { name: '参数' }).getAttribute('aria-valuenow')).toBe('34');
});

test('keeps the caret when the last newline is removed from a single-line parameter', async () => {
  const user = edit({
    kind: 'string',
    default: 'ab\ncd',
    control: 'text',
    controls: { options: ['text', 'textarea'], slider: null },
  });
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: '参数' });
  await user.click(input);
  input.setSelectionRange(2, 3);
  await user.keyboard('{Backspace}q');
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe('abqcd');
  expect(input.selectionStart).toBe(3);
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '展开编辑' }));
  const singleLine = screen.getByRole<HTMLInputElement>('textbox', { name: '参数' });
  expect(singleLine.tagName).toBe('INPUT');
  expect(singleLine.value).toBe('abqcd');
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '下一项' }));
});

test('rapid radio arrow keys move focus and select each enabled option once', async () => {
  const onChange = vi.fn();
  render(
    <RadioGroup
      label="选项"
      defaultValue="a"
      options={[
        { value: 'a', label: 'A' },
        { value: 'b', label: 'B', disabled: true },
        { value: 'c', label: 'C' },
        { value: 'd', label: 'D' },
      ]}
      onValueChange={onChange}
    />,
  );
  await userEvent.setup().tab();
  for (const next of ['C', 'D', 'A']) {
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    fireEvent.keyUp(document.activeElement!, { key: 'ArrowRight' });
    const option = screen.getByRole('radio', { name: next });
    expect(document.activeElement).toBe(option);
    expect(option.getAttribute('aria-checked')).toBe('true');
  }
  expect(onChange.mock.calls).toEqual([['c'], ['d'], ['a']]);
});
