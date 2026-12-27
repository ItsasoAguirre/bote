import type { PendingChange, SendOutcome } from './outbox';
import { expenseToRow, supabase } from './supabase';

/** React Native has no request timeout; without one, a bad connection would block the queue. */
const TIMEOUT_MS = 20_000;

type Response = { data: unknown; error: { code?: string } | null; status: number };

export async function withTimeout<R>(query: { abortSignal: (signal: AbortSignal) => PromiseLike<R> }): Promise<R> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await query.abortSignal(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Only an answer that clearly comes from the database counts. Anything else (no network, an
 * expired session, a Wi-Fi login page, the server down) is worth trying again.
 */
function outcomeOf({ data, error, status }: Response): SendOutcome {
  if (!error) return Array.isArray(data) ? 'sent' : 'retry';
  const refused = Boolean(error.code) && status >= 400 && status < 500 && ![401, 408, 429].includes(status);
  return refused ? 'rejected' : 'retry';
}

/** Sends one change. Safe to repeat if the answer to an earlier attempt was lost. */
export async function sendChange({ type, groupId, expense, overwrite }: PendingChange): Promise<SendOutcome> {
  const { id, ...fields } = expenseToRow(groupId, expense);
  const found = (response: Response) => Array.isArray(response.data) && response.data.length > 0;

  if (type === 'add') {
    return outcomeOf(
      await withTimeout(
        supabase
          .from('expenses')
          .upsert({ id, ...fields }, { ignoreDuplicates: !overwrite })
          .select('id'),
      ),
    );
  }

  // Without permission, or if the row is gone, these change nothing and give no error.
  if (type === 'update') {
    const response = await withTimeout(supabase.from('expenses').update(fields).eq('id', id).select('id'));
    const outcome = outcomeOf(response);
    return outcome === 'sent' && !found(response) ? 'rejected' : outcome;
  }

  const response = await withTimeout(supabase.from('expenses').delete().eq('id', id).select('id'));
  const outcome = outcomeOf(response);
  if (outcome !== 'sent' || found(response)) return outcome;
  const check = await withTimeout(supabase.from('expenses').select('id').eq('id', id));
  if (outcomeOf(check) !== 'sent') return 'retry';
  return found(check) ? 'rejected' : 'sent';
}
