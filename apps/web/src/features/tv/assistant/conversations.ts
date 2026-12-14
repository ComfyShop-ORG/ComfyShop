import { useRef, useState } from 'react';
import { openDB, type DBSchema } from 'idb';
import { z } from 'zod';
import { effect, product } from './canvas';
import { isSkillSection } from './workflows';
import { t } from '../../../app/i18n';
import { createRequestId } from '../../../data/request-id';

const engine = z.enum(['ai', 'pi', 'deep']);
export type Engine = z.infer<typeof engine>;
const names = { ai: 'AI SDK', pi: 'Pi Agent Core', deep: 'Deep Agents JS' };
export const engines = engine.options.map((value) => ({ value, label: names[value] }));

// 只持久化产品层的会话。SDK 消息、请求体、画布副本和二进制内容不进入此结构。
const generation = z.object({
  node: z.string(),
  key: z.string(),
  task: z.string().optional(),
  version: z.string(),
  kind: z.string(),
  status: z.enum([
    'ready',
    'pending',
    'queued',
    'running',
    'succeeded',
    'failed',
    'cancelled',
    'unverified',
  ]),
  outputs: z.array(z.string()),
  materials: z.array(z.object({ field: z.string(), output: z.string(), asset: z.string() })),
  // 已确认的输入摘要与价格边界；原始提示词、媒体及可重放的请求不入库。
  approval: z.object({
    input: z.string(),
    cost: z.string(),
    previousTaskId: z.string().nullable(),
  }),
  verified: z.boolean(),
  run: z.string(),
});
export type Generation = z.infer<typeof generation>;
const plan = z.object({ done: z.array(z.string()), remaining: z.array(z.string()) });
export type Plan = z.infer<typeof plan>;
const suggestion = z.object({
  name: z.string(),
  text: z.string(),
  source: z.string().nullable(),
  index: z.number().int(),
});
export type Suggestion = z.infer<typeof suggestion>;
const goal = product
  .pick({ slot: true, index: true, source: true })
  .extend({ run: z.string().optional() });
const checkpoint = z.object({
  user: z.string(),
  skill: z.string().refine(isSkillSection).optional(),
  selected: z.array(z.string()),
  context: z.object({ ids: z.array(z.string()), digest: z.string() }),
  keys: z.array(z.string()),
  goals: z.array(goal),
  plan: plan.optional(),
  state: z.enum(['working', 'stopped', 'failed', 'summary']),
});
export type Checkpoint = z.infer<typeof checkpoint>;
const aiSteps = z.union([z.literal(8), z.literal(16), z.literal(32), z.literal(64)]);
export const aiStepOptions = aiSteps.options.map((option) => String(option.value));
const preferences = z.object({
  thinking: z.enum(['off', 'low', 'high', 'max']),
  approval: z.enum(['read', 'ask', 'auto', 'scope']),
  aiSteps,
  piParallel: z.boolean(),
  deepSync: z.boolean(),
});
export type Preferences = z.infer<typeof preferences>;
const defaults: Preferences = {
  thinking: 'high',
  approval: 'auto',
  aiSteps: 64,
  piParallel: true,
  deepSync: false,
};

const metrics = z.object({
  preferences: preferences.optional(),
  reasoning: z.number().optional(),
  cached: z.number().optional(),
  engine,
  requests: z.number(),
  interventions: z.number(),
  tools: z.number(),
  writes: z.number(),
  skips: z.number(),
  corrections: z.number(),
  input: z.number().nullable(),
  output: z.number().nullable(),
  firstWrite: z.number().nullable(),
  duration: z.number(),
});
export type Metrics = z.infer<typeof metrics>;
const record = z.object({
  lastAttempt: metrics.optional(),
  scope: z.string(),
  id: z.string().uuid(),
  engine,
  preferences,
  updated: z.number(),
  version: z.number().int(),
  draft: z.string(),
  checkpoint: checkpoint.optional(),
  products: z.array(product),
  generations: z.array(generation),
  lines: z.array(
    z.object({
      id: z.string(),
      role: z.enum(['user', 'assistant']),
      text: z.string(),
      effects: z.array(effect).optional(),
      plan: plan.optional(),
      drafts: z.array(suggestion).optional(),
      refs: z.array(z.string()).optional(),
      interrupted: z.boolean().optional(),
      taskRows: z.array(z.object({ name: z.string(), status: z.string() })).optional(),
      metrics: metrics.optional(),
    }),
  ),
});
export type Conversation = z.infer<typeof record>;

interface HistoryDB extends DBSchema {
  chats: { key: [string, string]; value: Conversation; indexes: { scope: string } };
  current: { key: string; value: string };
}
function openHistory() {
  // 现有会话库的两个版本表结构相同。按现有版本打开，不重写用户选择或历史用量。
  return openDB<HistoryDB>('comfyshop-tv-conversations', undefined, {
    upgrade(db) {
      db.createObjectStore('chats', { keyPath: ['scope', 'id'] }).createIndex('scope', 'scope');
      db.createObjectStore('current');
    },
  });
}

export function blank(scope: string, engine: Engine = 'ai'): Conversation {
  return {
    scope,
    id: createRequestId(),
    engine,
    preferences: { ...defaults },
    updated: Date.now(),
    version: 0,
    draft: '',
    products: [],
    generations: [],
    lines: [],
  };
}

export async function readHistory(scope: string) {
  const db = await openHistory();
  try {
    const tx = db.transaction(['chats', 'current']);
    const [all, selected] = await Promise.all([
      tx.objectStore('chats').index('scope').getAll(scope),
      tx.objectStore('current').get(scope),
    ]);
    const items = all
      .map((row) => {
        // 旧记录只在下次实际保存时转换，保留原审批和关闭思考的选择。
        if (!row.preferences && 'auto' in row)
          return record.parse({
            ...row,
            preferences: {
              ...defaults,
              thinking: 'off',
              approval: row.auto === true ? 'auto' : 'ask',
            },
          });
        return record.parse(row);
      })
      .sort((a, b) => b.updated - a.updated);
    return {
      items,
      active: items.find((item) => item.id === selected) ?? items[0] ?? blank(scope),
    };
  } finally {
    db.close();
  }
}

export class ConversationConflict extends Error {}

// 首次发送即固定。模型载入失败或尚未写入时也保留这次选择。
export function engineLocked(chat: Conversation) {
  return !!(chat.lines.length || chat.lastAttempt || chat.checkpoint);
}

export function canStop({ checkpoint }: Conversation) {
  return (
    !!checkpoint &&
    checkpoint.state !== 'stopped' &&
    (checkpoint.state !== 'failed' || checkpoint.keys.length > 0)
  );
}

// 所有标签页按对话互斥。提问期间的输入由执行者写入，其他页仍可打开不同对话。
async function withLock(chat: Conversation, action: () => Promise<void>) {
  if (!navigator.locks) return action();
  await navigator.locks.request(chat.scope + chat.id, { ifAvailable: true }, async (lock) => {
    if (!lock) throw new ConversationConflict(t('tv.assistantBusy'));
    await action();
  });
}

async function persist(chat: Conversation, write: boolean) {
  const db = await openHistory();
  try {
    const tx = db.transaction(['chats', 'current'], 'readwrite');
    const chats = tx.objectStore('chats');
    const saved = await chats.get([chat.scope, chat.id]);
    // 两个标签页不能把同一份旧记录分别覆盖成两个分支。
    if (
      (saved?.version ?? 0) !== chat.version - Number(write) ||
      (saved && engineLocked(saved) && saved.engine !== chat.engine)
    ) {
      await tx.done;
      throw new ConversationConflict(t('tv.assistantConflict'));
    }
    if (write) await chats.put(record.parse(chat));
    if (!write || !saved) await tx.objectStore('current').put(chat.id, chat.scope);
    await tx.done;
  } finally {
    db.close();
  }
}

export function useConversations(initial: Awaited<ReturnType<typeof readHistory>>) {
  const [data, setData] = useState(initial);
  const [failure, setFailure] = useState('');
  const current = useRef(initial.active);
  const saving = useRef(Promise.resolve(true));

  const owner = useRef<string | null>(null);
  async function exclusive(action: () => Promise<void>) {
    if (!(await saving.current)) return;
    const chat = current.current;
    await withLock(chat, async () => {
      owner.current = chat.id;
      try {
        await action();
      } finally {
        owner.current = null;
      }
    });
  }

  function activate(chat: Conversation, write = false, afterSave = false) {
    const next = write ? { ...chat, version: chat.version + 1, updated: Date.now() } : chat;
    current.current = next;
    const publish = () =>
      setData(({ items }) => ({
        active: next,
        items: write ? [next, ...items.filter((c) => c.id !== next.id)] : items,
      }));
    if (!afterSave) publish();
    const operation = saving.current.then(async (ok) => {
      if (!ok) return false;
      try {
        if (!write || owner.current === chat.id) await persist(next, write);
        else await withLock(next, () => persist(next, write));
        // 回答和已停止提示出现时，立即刷新也必须能读到对应的操作回执。
        if (afterSave && current.current === next) publish();
        return true;
      } catch (error) {
        setFailure(
          error instanceof ConversationConflict ? error.message : t('tv.assistantStorage'),
        );
        return false;
      }
    });
    saving.current = operation;
    return operation;
  }
  function update(patch: Partial<Omit<Conversation, 'version' | 'scope' | 'id' | 'updated'>>) {
    const active = current.current;
    if (patch.engine && (owner.current || engineLocked(active))) return Promise.resolve(false);
    if (patch.preferences && (owner.current || canStop(active))) return Promise.resolve(false);
    return activate({ ...active, ...patch }, true, !!patch.lines);
  }
  return { ...data, failure, activate, update, exclusive };
}
