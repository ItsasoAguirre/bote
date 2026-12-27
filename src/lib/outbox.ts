import type { Expense, Group } from './types';

/**
 * A change to an expense, income or transfer that the server hasn't confirmed yet.
 * `delete` keeps the whole expense only to be able to name it if the server refuses.
 */
export type PendingChange = {
  id: string;
  groupId: string;
  type: 'add' | 'update' | 'delete';
  expense: Expense;
  /** `add` only: an earlier version may already be on the server, so replace it. */
  overwrite?: boolean;
};

/** `retry`: it didn't get through (no connection, server down…); `rejected`: it never will. */
export type SendOutcome = 'sent' | 'retry' | 'rejected';

type FlushHandlers = {
  onSent: (change: PendingChange) => void;
  /** Called once, after trying to send, with the changes that were refused and dropped. */
  onRejected: (changes: PendingChange[]) => void;
};

/** The groups as they look with the pending changes on top. */
export function applyChanges(groups: Group[], changes: PendingChange[]): Group[] {
  if (!changes.length) return groups;
  return groups.map((group) => {
    const mine = changes.filter((c) => c.groupId === group.id);
    if (!mine.length) return group;
    let expenses = group.expenses;
    for (const { type, expense } of mine) {
      const exists = expenses.some((e) => e.id === expense.id);
      if (type === 'delete') expenses = expenses.filter((e) => e.id !== expense.id);
      else if (exists) expenses = expenses.map((e) => (e.id === expense.id ? expense : e));
      else if (type === 'add') expenses = [expense, ...expenses];
      // An update of an expense someone else deleted: the server will refuse it.
    }
    return { ...group, expenses };
  });
}

/**
 * Adds a change to the queue, merging it with one waiting for the same expense, so that adding
 * and deleting offline doesn't notify the group. A change being sent right now is left alone.
 *
 * A waiting change may have reached the server even if we never got the answer, so the merged
 * one has to be right in both cases.
 */
export function mergeChange(queue: PendingChange[], change: PendingChange, sendingId: string | null): PendingChange[] {
  const index = queue.findIndex((c) => c.expense.id === change.expense.id && c.id !== sendingId);
  if (index < 0) return [...queue, change];
  const waiting = queue[index];
  const merged: PendingChange =
    change.type !== 'delete' && waiting.type !== 'update' ? { ...change, type: 'add', overwrite: true } : change;
  return queue.map((c, i) => (i === index ? merged : c));
}

/**
 * Queue of pending changes, saved on the device so it survives closing the app.
 * Changes are sent one by one, in order, and only leave the queue once the server answers.
 */
export function createOutbox(io: {
  read: () => Promise<PendingChange[]>;
  write: (queue: PendingChange[]) => Promise<void>;
  send: (change: PendingChange) => Promise<SendOutcome>;
}) {
  let queue: PendingChange[] = [];
  let sendingId: string | null = null;
  let flushing: Promise<boolean> | null = null;
  let saving: Promise<void> = Promise.resolve();
  let loading: Promise<void> | null = null;
  const listeners = new Set<(queue: PendingChange[]) => void>();

  const update = (next: PendingChange[]) => {
    queue = next;
    listeners.forEach((listener) => listener(next));
    // One write after another, so an older queue never lands on top of a newer one.
    saving = saving.then(() => io.write(next)).catch(() => {});
  };

  const sendAll = async ({ onSent, onRejected }: FlushHandlers): Promise<boolean> => {
    const rejected: PendingChange[] = [];
    let finished = true;
    while (queue.length) {
      const change = queue[0];
      sendingId = change.id;
      const outcome = await io.send(change).catch((): SendOutcome => 'retry');
      sendingId = null;
      if (outcome === 'retry') {
        finished = false;
        break;
      }
      if (outcome === 'sent') onSent(change);
      else rejected.push(change);
      update(queue.filter((c) => c.id !== change.id));
    }
    if (rejected.length) onRejected(rejected);
    return finished;
  };

  return {
    /** Loads the changes left from the last time the app was open. */
    load: (): Promise<void> => {
      loading ??= io.read().then((stored) => {
        if (stored.length) update([...stored, ...queue]);
      });
      return loading;
    },
    subscribe: (listener: (queue: PendingChange[]) => void) => {
      listeners.add(listener);
      listener(queue);
      return () => void listeners.delete(listener);
    },
    add: (change: PendingChange) => update(mergeChange(queue, change, sendingId)),
    /** Forgets the changes of a group I no longer have. */
    dropGroup: (groupId: string) => update(queue.filter((c) => c.groupId !== groupId || c.id === sendingId)),
    /** Sends everything. Resolves to false if something is still waiting for a connection. */
    flush: (handlers: FlushHandlers): Promise<boolean> => {
      flushing ??= sendAll(handlers).finally(() => {
        flushing = null;
      });
      return flushing;
    },
  };
}
