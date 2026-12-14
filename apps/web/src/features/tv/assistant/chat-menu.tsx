import { useRef, useState } from 'react';
import { ChevronDownIcon } from '@radix-ui/react-icons';
import { Button, DropdownMenu, SelectTrigger, Select } from '@comfyshop/ui';
import { t } from '../../../app/i18n';
import { RecordChoices } from '../../../components/workspace-record-options';
import {
  aiStepOptions,
  engines,
  engineLocked,
  type Conversation,
  type Engine,
  type Metrics,
  type Preferences,
  type useConversations,
} from './conversations';

export function ChatMenu({
  chats,
  disabled,
  choose,
}: {
  chats: ReturnType<typeof useConversations>;
  disabled: boolean;
  choose: (chat: Conversation) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [width, setWidth] = useState<number>();
  const label = t('tv.assistantHistory');
  const options = chats.items
    .filter((chat) => chat.lines.length || chat.draft || chat.id === chats.active.id)
    .map(({ id, lines }) => ({ id, name: lines[0]?.text.slice(0, 100) || t('tv.assistantNew') }));
  return (
    <DropdownMenu.Root
      onOpenChange={(open) => {
        if (open) setWidth(trigger.current?.closest('header')?.clientWidth);
      }}
    >
      <DropdownMenu.Trigger asChild>
        <Button
          className="assistant-history"
          ref={trigger}
          variant="ghost"
          aria-label={label}
          disabled={disabled}
        >
          <span>{t('tv.assistant')}</span>
          <ChevronDownIcon />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="ui-menu project-menu"
          style={{ width }}
          align="start"
          aria-label={label}
          aria-labelledby={undefined}
          collisionPadding={12}
        >
          <DropdownMenu.Label className="ui-menu-item muted">{label}</DropdownMenu.Label>
          <RecordChoices
            options={options}
            value={chats.active.id}
            onValueChange={(id) => {
              const next = chats.items.find((c) => c.id === id);
              if (next && next.id !== chats.active.id) choose(next);
            }}
          />
          {!options.length && <div className="ui-menu-item muted">{t('tv.assistantEmpty')}</div>}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

const thinking = [
  { value: 'off', label: t('tv.assistantOffLevel'), description: t('tv.assistantOffHint') },
  { value: 'low', label: t('tv.assistantLow'), description: t('tv.assistantLowHint') },
  { value: 'high', label: t('tv.assistantHigh'), description: t('tv.assistantHighHint') },
  { value: 'max', label: t('tv.assistantMax'), description: t('tv.assistantMaxHint') },
];
const approvals = [
  { value: 'read', label: t('tv.assistantReadMode'), description: t('tv.assistantReadHint') },
  { value: 'ask', label: t('tv.assistantAskMode'), description: t('tv.assistantAskHint') },
  { value: 'auto', label: t('tv.assistantAuto'), description: t('tv.assistantAutoHint') },
  { value: 'scope', label: t('tv.assistantScopeMode'), description: t('tv.assistantScopeHint') },
];

function engineSetting(engine: Engine, prefs: Preferences) {
  if (engine === 'ai')
    return {
      label: t('tv.assistantAiSteps'),
      value: String(prefs.aiSteps),
      options: aiStepOptions.map((id) => ({ id, name: id })),
      patch: (v: string) => ({ aiSteps: Number(v) as Preferences['aiSteps'] }),
    };
  if (engine === 'pi')
    return {
      label: t('tv.assistantPiReads'),
      value: prefs.piParallel ? 'parallel' : 'serial',
      options: [
        { id: 'parallel', name: t('tv.assistantParallel') },
        { id: 'serial', name: t('tv.assistantSerial') },
      ],
      patch: (v: string) => ({ piParallel: v === 'parallel' }),
    };
  return {
    label: t('tv.assistantDeepMemory'),
    value: prefs.deepSync ? 'sync' : 'async',
    options: [
      { id: 'async', name: t('tv.assistantAsync') },
      { id: 'sync', name: t('tv.assistantSync') },
    ],
    patch: (v: string) => ({ deepSync: v === 'sync' }),
  };
}

export function RequestSettings({ metrics }: { metrics: Metrics }) {
  if (!metrics.requests) return null;
  const engine = engines.find((e) => e.value === metrics.engine)!.label;
  const prefs = metrics.preferences;
  if (!prefs)
    return (
      <p className="form-hint">
        {t('tv.assistantEngine')} · {engine}
      </p>
    );
  const advanced = engineSetting(metrics.engine, prefs);
  return (
    <p className="form-hint">
      {t(
        'tv.assistantRequestSettings',
        engine,
        thinking.find((o) => o.value === prefs.thinking)!.label,
        approvals.find((o) => o.value === prefs.approval)!.label,
      )}
      {' · ' + advanced.label + ' ' + advanced.options.find((o) => o.id === advanced.value)!.name}
    </p>
  );
}

export function ChatSettings({
  chats,
  disabled,
}: {
  chats: ReturnType<typeof useConversations>;
  disabled: boolean;
}) {
  const { active, update } = chats;
  const { engine, preferences: prefs } = active;
  const label = engines.find((e) => engine === e.value)!.label;
  const pinned = engineLocked(active);
  const advanced = engineSetting(engine, prefs);
  const change = (patch: Partial<Preferences>) =>
    void update({ preferences: { ...prefs, ...patch } });
  return (
    <div className="assistant-settings">
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild disabled={disabled}>
          <SelectTrigger
            variant="ghost"
            size="small"
            aria-label={t('tv.assistantEngine')}
            title={t('tv.assistantEngine')}
          >
            <span>{label}</span>
            <ChevronDownIcon />
          </SelectTrigger>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="ui-menu" align="start" side="top" collisionPadding={12}>
            <DropdownMenu.Label className="ui-menu-note">
              {pinned ? t('tv.assistantEnginePinned', label) : t('tv.assistantEngineChoice')}
            </DropdownMenu.Label>
            {!pinned && (
              <RecordChoices
                options={engines.map(({ value, label }) => ({ id: value, name: label }))}
                value={engine}
                onValueChange={(value) => void update({ engine: value as Engine })}
              />
            )}
            <DropdownMenu.Label className="ui-menu-item muted">{advanced.label}</DropdownMenu.Label>
            <RecordChoices {...advanced} onValueChange={(value) => change(advanced.patch(value))} />
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <Select
        label={t('tv.assistantThinking')}
        menuHint={t('tv.assistantNextThinking')}
        triggerProps={{ title: t('tv.assistantThinking') }}
        size="small"
        variant="ghost"
        options={thinking}
        value={prefs.thinking}
        disabled={disabled}
        onValueChange={(value) => change({ thinking: value as Preferences['thinking'] })}
      />
      <Select
        label={t('tv.assistantApproval')}
        menuHint={t('tv.assistantNextApproval')}
        triggerProps={{ title: t('tv.assistantApproval') }}
        size="small"
        variant="ghost"
        options={approvals}
        value={prefs.approval}
        disabled={disabled}
        onValueChange={(value) => change({ approval: value as Preferences['approval'] })}
      />
    </div>
  );
}
