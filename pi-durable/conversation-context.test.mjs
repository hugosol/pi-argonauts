import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai';
import { AssistantEntry, CompactionEntry, Harness, LiveDoc, UserEntry, createRegistry } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { contextProjection, historyContext } from './conversation-context.mjs';

const user = content => [{ role: 'user', content, timestamp: 1 }];
const reply = (totalTokens, stopReason = 'stop') => [{ role: 'assistant', stopReason,
  content: [{ type: 'text', text: 'ok' }], timestamp: 2, usage: { totalTokens } }];

test('active context survives the watch window, excludes pre-summary usage and agrees with read-only history', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'console-context-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const database = join(directory, 'conversation.sqlite');
  const models = createModels();
  const harness = await Harness.open(await openNodeSqliteStorage(database), { models, registry: createRegistry() }, context);
  const agent = { model: { provider: 'fixture', modelId: 'missing' }, thinkingLevel: 'high',
    compaction: { enabled: false, reserveTokens: 4096, modelOverrides: { 'fixture/missing': { enabled: true, backgroundTokens: 0 } } } };
  let id, compacted, forkId;
  try {
    const conversation = await harness.root(context, { agent });
    id = conversation.id;
    const project = contextProjection(conversation, models);
    const snapshot = async () => {
      const watch = await conversation.watch(context, { min: 1 });
      try { return await project(watch.value); } finally { await watch.stop(); }
    };
    const initial = await snapshot();
    assert.equal(initial.model, 'fixture/missing');
    assert.equal(initial.thinking, 'high');
    assert.equal(initial.contextWindow, undefined);
    assert.equal(initial.tokens, 0);
    assert.equal(initial.compaction.enabled, true);
    assert.equal(initial.compaction.backgroundTokens, 0);
    assert.equal(initial.compaction.reserveTokens, 4096);
    const kept = await conversation.commit(async tx => {
      await tx.appendEntry(UserEntry, id, { model: user('old history') });
      const kept = await tx.appendEntry(AssistantEntry, id, { model: reply(80000) });
      await tx.appendEntry(AssistantEntry, id, { model: reply(99000, 'aborted') });
      await tx.appendEntry(UserEntry, id, { model: user('1234567') });
      return kept.id;
    }, context);
    assert.equal((await snapshot()).tokens, 80002);
    const fork = await conversation.fork(kept, { ownership: { kind: 'ownerless' } }, context);
    forkId = fork.id;
    await fork.commit(tx => tx.appendEntry(UserEntry, forkId, { model: user('abc') }), context);
    await conversation.commit(tx => tx.appendEntry(CompactionEntry, id,
      { head: kept, model: user('sum'), data: { reason: 'threshold' } }), context);
    compacted = await snapshot();
    assert.equal(compacted.tokens, 4);
    for (const [live, expected] of [
      [{ compactions: [{ blocking: false }] }, 'background'],
      [{ compactions: [{ blocking: false }, { blocking: true }] }, 'blocking'],
      [{ compactionFailure: { error: 'private details' } }, 'failed'],
      [{}, undefined],
    ]) {
      await conversation.commit(async tx => {
        const state = await tx.doc(LiveDoc, id);
        delete state.compactions;
        delete state.compactionFailure;
        Object.assign(state, live);
      }, context);
      const info = await snapshot();
      assert.equal(info.compression, expected);
      assert.equal(info.tokens, 4);
      assert.doesNotMatch(JSON.stringify(info), /private details/);
    }
  } finally {
    await harness.close(context);
  }
  const before = await readFile(database);
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    const branch = await historyContext(db, forkId, agent, models);
    assert.equal(branch.tokens, 80001, 'only the inherited prefix and this branch contribute');
    const offline = await historyContext(db, id, agent, models);
    assert.deepEqual(offline, { model: compacted.model, thinking: 'high', contextWindow: undefined, tokens: 4, compaction: compacted.compaction });
  } finally {
    db.close();
  }
  assert.deepEqual(await readFile(database), before);
});
