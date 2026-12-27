import assert from 'node:assert/strict';
import { test } from 'node:test';

import { applyChanges, createOutbox, type PendingChange, type SendOutcome } from './outbox.ts';
import type { Expense, Group } from './types.ts';

let nextId = 0;

function expense(id: string, title = id): Expense {
  return { id, title, kind: 'expense', amount: 100, paidBy: 'ana', splitAmong: ['ana'], date: '2026-01-01' };
}

function change(type: PendingChange['type'], e: Expense): PendingChange {
  return { id: `change-${nextId++}`, type, groupId: 'g', expense: e };
}

function group(...expenses: Expense[]): Group {
  return { id: 'g', name: 'Trip', currency: 'EUR', members: [], categories: [], expenses, createdAt: '' };
}

/**
 * Server that answers like sendChange. `offline`: nothing arrives. `lost`: changes arrive, but
 * the answer doesn't. `broken`: sending throws.
 */
function fakeServer(...existing: Expense[]) {
  const server = {
    mode: 'online' as 'online' | 'offline' | 'lost' | 'broken',
    rows: new Map(existing.map((e) => [e.id, e])),
    received: [] as PendingChange['type'][],
    send: async ({ type, expense: e, overwrite }: PendingChange): Promise<SendOutcome> => {
      if (server.mode === 'broken') throw new Error('broken');
      if (server.mode === 'offline') return 'retry';
      server.received.push(type);
      if (type === 'update' && !server.rows.has(e.id)) return 'rejected';
      if (type === 'delete') server.rows.delete(e.id);
      else if (type === 'update' || overwrite || !server.rows.has(e.id)) server.rows.set(e.id, e);
      return server.mode === 'lost' ? 'retry' : 'sent';
    },
  };
  return server;
}

function fakeStorage() {
  let saved = '[]';
  return {
    read: async () => JSON.parse(saved) as PendingChange[],
    write: async (queue: PendingChange[]) => {
      saved = JSON.stringify(queue);
    },
  };
}

function recorder() {
  const sent: PendingChange[] = [];
  const rejected: PendingChange[] = [];
  return {
    sent,
    rejected,
    onSent: (c: PendingChange) => void sent.push(c),
    onRejected: (cs: PendingChange[]) => void rejected.push(...cs),
  };
}

/** Lets pending promises (such as writes to storage) finish. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('changes made offline survive a restart and are sent once', async () => {
  const server = fakeServer();
  const storage = fakeStorage();
  server.mode = 'offline';
  const before = createOutbox({ ...storage, send: server.send });
  before.add(change('add', expense('a')));
  before.add(change('add', expense('b')));
  assert.equal(await before.flush(recorder()), false);
  await settle();

  const after = createOutbox({ ...storage, send: server.send });
  await Promise.all([after.load(), after.load()]);
  let queue: PendingChange[] = [];
  after.subscribe((q) => (queue = q));
  assert.equal(queue.length, 2);

  server.mode = 'online';
  const result = recorder();
  assert.equal(await after.flush(result), true);
  await settle();
  assert.deepEqual([...server.rows.keys()], ['a', 'b']);
  assert.equal(result.sent.length, 2);
  assert.deepEqual(await storage.read(), []);
});

test('adding and deleting offline never creates the expense; adding and editing sends one add', async () => {
  const server = fakeServer();
  const outbox = createOutbox({ ...fakeStorage(), send: server.send });
  outbox.add(change('add', expense('a')));
  outbox.add(change('delete', expense('a')));
  outbox.add(change('add', expense('b', 'old')));
  outbox.add(change('update', expense('b', 'new')));
  await outbox.flush(recorder());
  assert.deepEqual(server.received, ['delete', 'add']);
  assert.deepEqual([...server.rows.values()], [expense('b', 'new')]);
});

// An add that got no answer may or may not be on the server: both cases must end the same.
const followUps: PendingChange['type'][][] = [
  ['update'],
  ['delete'],
  ['delete', 'add'],
  ['update', 'delete'],
  ['update', 'delete', 'add'],
];
for (const followUp of followUps) {
  test(`add without an answer, then ${followUp.join(' + ')}`, async () => {
    for (const mode of ['lost', 'offline'] as const) {
      const server = fakeServer();
      const outbox = createOutbox({ ...fakeStorage(), send: server.send });
      server.mode = mode;
      outbox.add(change('add', expense('a', 'old')));
      await outbox.flush(recorder());

      server.mode = 'online';
      for (const type of followUp) outbox.add(change(type, expense('a', 'new')));
      const result = recorder();
      assert.equal(await outbox.flush(result), true);
      const expected = followUp.at(-1) === 'delete' ? [] : [expense('a', 'new')];
      assert.deepEqual([...server.rows.values()], expected, mode);
      assert.deepEqual(result.rejected, [], mode);
    }
  });
}

for (const mode of ['lost', 'offline'] as const) {
  test(`undoing a delete that got no answer (${mode}) keeps the expense`, async () => {
    const server = fakeServer(expense('a'));
    const outbox = createOutbox({ ...fakeStorage(), send: server.send });
    server.mode = mode;
    outbox.add(change('delete', expense('a')));
    await outbox.flush(recorder());

    server.mode = 'online';
    outbox.add(change('add', expense('a')));
    await outbox.flush(recorder());
    assert.deepEqual([...server.rows.values()], [expense('a')]);
  });
}

test('edits made while the add is being sent go afterwards, as one', async () => {
  const server = fakeServer();
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const outbox = createOutbox({
    ...fakeStorage(),
    send: async (c) => {
      await gate;
      return server.send(c);
    },
  });
  outbox.add(change('add', expense('a', 'v1')));
  const flushing = outbox.flush(recorder());
  outbox.add(change('update', expense('a', 'v2')));
  outbox.add(change('update', expense('a', 'v3')));
  release();
  assert.equal(await flushing, true);
  assert.deepEqual(server.received, ['add', 'update']);
  assert.deepEqual([...server.rows.values()], [expense('a', 'v3')]);
});

test('a rejected change is reported and dropped, and the rest are sent; an exception is retried', async () => {
  const server = fakeServer();
  const outbox = createOutbox({ ...fakeStorage(), send: server.send });
  outbox.add(change('update', expense('gone')));
  outbox.add(change('add', expense('a')));
  server.mode = 'broken';
  assert.equal(await outbox.flush(recorder()), false);

  server.mode = 'online';
  const result = recorder();
  assert.equal(await outbox.flush(result), true);
  assert.deepEqual(result.rejected.map((c) => c.expense.id), ['gone']);
  assert.deepEqual([...server.rows.keys()], ['a']);
});

test('two flushes at once send each change once', async () => {
  const server = fakeServer();
  const outbox = createOutbox({ ...fakeStorage(), send: server.send });
  outbox.add(change('add', expense('a')));
  await Promise.all([outbox.flush(recorder()), outbox.flush(recorder())]);
  assert.deepEqual(server.received, ['add']);
});

test('applying changes twice gives the same result, and a dropped group sends nothing', async () => {
  const changes = [change('add', expense('a')), change('delete', expense('b')), change('update', expense('gone'))];
  const once = applyChanges([group(expense('b'))], changes);
  assert.deepEqual(once, [group(expense('a'))]);
  assert.deepEqual(applyChanges(once, changes), once);

  const server = fakeServer();
  const outbox = createOutbox({ ...fakeStorage(), send: server.send });
  outbox.add(change('add', expense('a')));
  outbox.dropGroup('g');
  await outbox.flush(recorder());
  assert.deepEqual(server.received, []);
});
