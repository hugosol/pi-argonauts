import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { calculateContextTokens, estimateMessageTokens } from '@earendil-works/pi-ai/utils/estimate';
import { AgentDoc, DEFAULT_COMPACTION_POLICY, Harness, LiveDoc, MemoryStorage, createRegistry } from '@earendil-works/pi-durable';

// Only a request after the latest head includes its summary. Retained replies
// still carry usage for the old prefix, even when they appear after the summary.
function contextTokens({ head, entries, contributions, messages }) {
  let tokens = 0;
  let start = 0;
  for (let i = entries.length - 1; i >= 0 && (!head || entries[i].id > head.id); i--) {
    const measured = contributions[i].findLast(message => message.role === 'assistant' && calculateContextTokens(message.usage) > 0);
    if (!measured) continue;
    tokens = calculateContextTokens(measured.usage);
    start = messages.lastIndexOf(measured) + 1;
    break;
  }
  for (let i = start; i < messages.length; i++) tokens += estimateMessageTokens(messages[i]);
  return tokens;
}

function modelInfo(agent, models) {
  const ref = agent.model;
  const model = ref && `${ref.provider}/${ref.modelId}`;
  const contextWindow = ref && !models.getError?.() && models.getModel(ref.provider, ref.modelId)?.contextWindow;
  const { modelOverrides, ...settings } = agent.compaction ?? {};
  return {
    model, thinking: agent.thinkingLevel ?? 'off',
    contextWindow: contextWindow > 0 ? contextWindow : undefined,
    compaction: { ...DEFAULT_COMPACTION_POLICY, ...settings, ...modelOverrides?.[model] },
  };
}

function compressionStatus(live) {
  if (live?.compactions?.length) return live.compactions.some(task => task.blocking) ? 'blocking' : 'background';
  if (live?.compactionFailure) return 'failed';
}

// One cache per serialized watch. Stream deltas update pi.live but do not change
// the committed context. Entry IDs stay valid as the watch window slides.
export function contextProjection(conversation, models) {
  let lastEntry;
  let lastAgent;
  let info;
  return async ({ entries, docs }) => {
    const tail = entries.at(-1)?.id;
    const agent = docs[AgentDoc.definition.kind];
    const compression = compressionStatus(docs[LiveDoc.definition.kind]);
    if (info && lastEntry === tail && lastAgent === agent && info.compression === compression) return info;
    let tokens = info?.tokens ?? 0;
    if (tail !== lastEntry) tokens = contextTokens(await conversation.context(BACKGROUND_CONTEXT, { at: tail }));
    info = { ...modelInfo(agent, models), tokens, compression };
    lastEntry = tail;
    lastAgent = agent;
    return info;
  };
}

// SqliteStorage.open attempts migrations. Give the SDK only the active range
// from the existing read transaction so it applies edits and tool ordering just
// as it does live, without opening the stored session for writing or recovery.
export async function historyContext(db, conversationId, agent, models) {
  const storage = new MemoryStorage();
  const conversation = db.prepare('SELECT record FROM conversations WHERE id = ?');
  const marker = db.prepare('SELECT head FROM entries WHERE conversation_id = ? AND head IS NOT NULL AND id <= ? ORDER BY id DESC LIMIT 1');
  const rows = db.prepare('SELECT record FROM entries WHERE conversation_id = ? AND id BETWEEN ? AND ? ORDER BY id');
  const seen = new Set();
  let id = conversationId;
  let end = Number.MAX_SAFE_INTEGER;
  let start;
  while (true) {
    if (seen.has(id)) throw new Error('Cyclic conversation ancestry');
    seen.add(id);
    const record = JSON.parse(conversation.get(id).record);
    start ??= marker.get(id, end)?.head;
    const writes = [{ type: 'conversation', value: record }];
    for (const row of rows.iterate(id, start ?? 1, end)) {
      const entry = JSON.parse(row.record);
      delete entry.data;
      writes.push({ type: 'entry', value: entry });
    }
    storage.prepareCommit(writes).apply();
    if (!record.parent) break;
    id = record.parent.conversationId;
    end = Math.min(end, record.parent.at);
  }
  const harness = await Harness.open(storage, { registry: createRegistry(), models, readOnly: true }, BACKGROUND_CONTEXT);
  try {
    const saved = await harness.conversation(conversationId, BACKGROUND_CONTEXT);
    const tokens = contextTokens(await saved.context(BACKGROUND_CONTEXT));
    return { ...modelInfo(agent, models), tokens };
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
  }
}
