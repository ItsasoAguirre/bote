import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Alert, AppState, Platform } from 'react-native';

import { t } from '@/i18n';
import { nextColor } from '@/lib/colors';
import { planImport, type GroupBackup } from '@/lib/backup';
import { newId } from '@/lib/id';
import { applyChanges, createOutbox, type PendingChange } from '@/lib/outbox';
import { Notifications, registerForPushNotifications } from '@/lib/push';
import { dateKey, planRecurrence, resumeDate } from '@/lib/recurring';
import { sendChange, withTimeout } from '@/lib/send-change';
import {
  categoryToRow,
  expenseToRow,
  recurringToRow,
  GROUP_SELECT,
  memberToRow,
  memberToRpc,
  rowToGroup,
  storagePrefix,
  supabase,
  supabaseConfigured,
} from '@/lib/supabase';
import type { Category, Expense, Group, GroupType, Member, RecurringExpense } from '@/lib/types';

/** Last data fetched from the server, so groups can be viewed offline. */
const CACHE_KEY = `${storagePrefix}:cache:v2`;
/** Changes to expenses not confirmed by the server yet (see lib/outbox.ts). */
const OUTBOX_KEY = `${storagePrefix}:outbox:v1`;
/** How often to try again while offline and with the app open. */
const RETRY_MS = 15_000;
/** Which member "I" am in each group, per device: { [groupId]: memberId }. */
const ME_KEY = `${storagePrefix}:me:v1`;
/** Data from the first, local-only version of the app. Uploaded once, then removed. */
const LEGACY_KEY = `${storagePrefix}:groups:v1`;

export type GroupInput = {
  name: string;
  emoji?: string | null;
  currency: string;
  members: Member[];
  /** Only used when creating; the type can't change later. */
  type?: GroupType;
};
export type ExpenseInput = Omit<Expense, 'id'>;
export type SyncStatus = 'connecting' | 'online' | 'offline' | 'not-configured';

type Result = { error: unknown };

type GroupsContextValue = {
  ready: boolean;
  status: SyncStatus;
  /** This device's (anonymous) user id, once signed in. */
  userId: string | null;
  /** Includes the pending changes. */
  groups: Group[];
  /** How many changes are waiting to be sent. */
  pendingCount: number;
  /** Expenses with changes waiting to be sent. */
  pendingExpenses: ReadonlySet<string>;
  me: Record<string, string>;
  /** Sends the pending changes and gets the latest data. */
  refresh: () => Promise<void>;
  /** Creates the group on the server. Throws if it fails. Returns the new id. */
  createGroup: (input: GroupInput) => Promise<string>;
  /** Joins a group with its invite code. Throws if the code is wrong. Returns the group id. */
  joinGroup: (code: string) => Promise<string>;
  /** Both invite codes (editor and read-only). Only editors get them; throws otherwise or offline. */
  getInviteCodes: (id: string) => Promise<{ editor: string; viewer: string }>;
  updateGroup: (id: string, input: GroupInput) => Promise<boolean>;
  leaveGroup: (id: string) => Promise<boolean>;
  /** Mutes or unmutes the group's push notifications (only for me). */
  setMuted: (id: string, muted: boolean) => Promise<boolean>;
  /** Hides or shows the group in my list (only for me). */
  setArchived: (id: string, archived: boolean) => Promise<boolean>;
  /** Deletes the group for everyone. Only its creator can. */
  deleteGroup: (id: string) => Promise<boolean>;
  addMember: (groupId: string, name: string) => Promise<string | null>;
  /** Creates a custom category in the group. Returns its id, or null if saving failed. */
  addCategory: (groupId: string, input: Omit<Category, 'id'>) => Promise<string | null>;
  deleteCategory: (groupId: string, categoryId: string) => Promise<boolean>;
  setMe: (groupId: string, memberId: string) => void;
  // Expenses, incomes and transfers also work offline: they are applied right away and sent when
  // there is a connection.
  addExpense: (groupId: string, input: ExpenseInput) => Expense;
  /** Puts back an expense that was just deleted (for "Deshacer"), keeping its id. */
  restoreExpense: (groupId: string, expense: Expense) => void;
  updateExpense: (groupId: string, expenseId: string, input: ExpenseInput) => void;
  deleteExpense: (groupId: string, expense: Expense) => void;
  /**
   * Repeats an expense every month on the day of its date. If that date is today or earlier,
   * the first expense is added now; the server creates the following ones.
   */
  addRecurring: (groupId: string, input: ExpenseInput) => Promise<boolean>;
  /**
   * Creates a new group from a backup (new ids everywhere, recurring rules paused).
   * All or nothing: if any step fails the partial group is deleted. Returns the new group id.
   */
  importGroup: (backup: GroupBackup) => Promise<string>;
  /** Pauses or resumes a rule. Resuming doesn't back-fill the months it was paused. */
  setRecurringActive: (groupId: string, id: string, active: boolean) => Promise<boolean>;
  /** Deletes a rule; the expenses it already created are kept. */
  deleteRecurring: (groupId: string, id: string) => Promise<boolean>;
};

const GroupsContext = createContext<GroupsContextValue | null>(null);

function parse<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** Runs server calls in order and stops at the first error. */
async function sequence(...steps: (() => PromiseLike<Result>)[]): Promise<Result> {
  for (const step of steps) {
    const { error } = await step();
    if (error) return { error };
  }
  return { error: null };
}

const outbox = createOutbox({
  read: async () => parse<PendingChange[]>(await AsyncStorage.getItem(OUTBOX_KEY), []),
  write: (queue) => AsyncStorage.setItem(OUTBOX_KEY, JSON.stringify(queue)),
  send: sendChange,
});

async function ensureSession(): Promise<boolean> {
  const { data, error: sessionError } = await supabase.auth.getSession();
  if (data.session) return true;
  // There is a session but it couldn't be renewed, usually for lack of connection. Signing in
  // now would replace it with a new user, who has no access to any of the groups.
  if (sessionError) return false;
  const { error } = await supabase.auth.signInAnonymously();
  return !error;
}

/** Creates the group and its members atomically. Safe to retry with the same id. */
async function createOnServer(id: string, input: GroupInput, expenses: Expense[] = []): Promise<Result> {
  return sequence(
    () =>
      supabase.rpc('create_group', {
        p_id: id,
        p_name: input.name,
        p_currency: input.currency,
        p_members: input.members.map(memberToRpc),
        p_emoji: input.emoji ?? null,
        p_type: input.type ?? 'expenses',
      }),
    () =>
      expenses.length
        ? supabase.from('expenses').upsert(expenses.map((e) => expenseToRow(id, e)))
        : Promise.resolve({ error: null }),
  );
}

/** Uploads groups created with the local-only version of the app. */
async function migrateLegacy(): Promise<void> {
  const raw = await AsyncStorage.getItem(LEGACY_KEY);
  const legacy = parse<Group[] | null>(raw, null);
  if (!legacy) return;
  for (const g of legacy) {
    const { error } = await createOnServer(g.id, g, g.expenses);
    if (error) return; // Try again on the next sync.
  }
  await AsyncStorage.removeItem(LEGACY_KEY);
}

export function GroupsProvider({ children }: { children: ReactNode }) {
  /** What the server has, as far as we know. */
  const [serverGroups, setServerGroups] = useState<Group[]>([]);
  const [pending, setPending] = useState<PendingChange[]>([]);
  const groups = useMemo(() => applyChanges(serverGroups, pending), [serverGroups, pending]);
  const pendingExpenses = useMemo(() => new Set(pending.map((c) => c.expense.id)), [pending]);
  const [me, setMeMap] = useState<Record<string, string>>({});
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState<SyncStatus>(supabaseConfigured ? 'connecting' : 'not-configured');
  const [userId, setUserId] = useState<string | null>(null);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** "group:member" pairs already sent to the server, so each is sent once. */
  const sentMe = useRef(new Set<string>());

  /** How many changes have been sent, to notice data requested before the last one. */
  const sentCount = useRef(0);
  const syncing = useRef<Promise<void> | null>(null);

  const refresh = useCallback(async () => {
    if (!supabaseConfigured) return;
    const load = () =>
      withTimeout(supabase.from('groups').select(GROUP_SELECT).order('created_at', { ascending: false }));
    let sentBefore = sentCount.current;
    let { data, error } = await load();
    while (!error && sentBefore !== sentCount.current) {
      sentBefore = sentCount.current;
      ({ data, error } = await load());
    }
    if (error || !data) {
      setStatus('offline');
      return;
    }
    setServerGroups(data.map(rowToGroup));
    setStatus('online');
  }, []);

  /** Sends the pending changes. Returns false if some are still waiting for a connection. */
  const sendPending = useCallback(async () => {
    if (!supabaseConfigured) return false;
    const finished = await outbox.flush({
      onSent: (change) => {
        sentCount.current += 1;
        setServerGroups((gs) => applyChanges(gs, [change]));
      },
      onRejected: (changes) => {
        const titles = [...new Set(changes.map((c) => `• ${c.expense.title}`))].join('\n');
        Alert.alert(t('groupsStore.rejectedTitle'), t('groupsStore.rejectedMessage', { titles }));
      },
    });
    if (!finished) setStatus('offline');
    return finished;
  }, []);

  const sync = useCallback((): Promise<void> => {
    const run = async () => {
      if (!supabaseConfigured) return;
      try {
        if (!(await ensureSession())) {
          setStatus('offline');
          return;
        }
        const { data } = await supabase.auth.getSession();
        setUserId(data.session?.user.id ?? null);
        await migrateLegacy();
        const finished = await sendPending();
        await refresh();
        if (!finished) setStatus('offline');
      } catch {
        setStatus('offline');
      }
    };
    syncing.current ??= run().finally(() => {
      syncing.current = null;
    });
    return syncing.current;
  }, [refresh, sendPending]);

  useEffect(() => outbox.subscribe(setPending), []);

  // Load the offline cache first, then sync with the server.
  useEffect(() => {
    Promise.all([AsyncStorage.multiGet([CACHE_KEY, ME_KEY]), outbox.load()])
      .then(([[[, cache], [, meRaw]]]) => {
        // Older caches have no categories field.
        setServerGroups(parse<Group[]>(cache, []).map((g) => ({ ...g, categories: g.categories ?? [], recurring: g.recurring ?? [] })));
        setMeMap(parse<Record<string, string>>(meRaw, {}));
      })
      .catch(() => {})
      .finally(() => {
        setReady(true);
        void sync();
      });
  }, [sync]);

  // Sync again whenever the app comes back to the foreground.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void sync();
    });
    return () => sub.remove();
  }, [sync]);

  // While offline, keep trying: nothing tells us when the connection is back.
  useEffect(() => {
    if (status !== 'offline') return;
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void sync();
    }, RETRY_MS);
    return () => clearInterval(timer);
  }, [status, sync]);

  // Live updates: any change on the server triggers a (debounced) refetch. Changes made while the
  // channel is down are never delivered, so also refetch each time it (re)connects, and when a
  // notification arrives with the app open.
  useEffect(() => {
    if (!userId) return;
    const scheduleRefresh = () => {
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
      refreshTimer.current = setTimeout(() => void refresh(), 300);
    };
    const channel = supabase.channel('group-changes', {
      // Report SUBSCRIBED only once changes are really being delivered, so none is missed in between.
      config: { postgres_changes_options: { wait: true } },
    });
    for (const table of ['groups', 'members', 'categories', 'expenses', 'recurring_expenses']) {
      channel.on('postgres_changes', { event: '*', schema: 'public', table }, scheduleRefresh);
    }
    // Called again after every reconnection, not only the first time.
    channel.subscribe((state) => {
      if (state === 'SUBSCRIBED') scheduleRefresh();
    });
    const received =
      Platform.OS === 'web' ? null : Notifications.addNotificationReceivedListener(scheduleRefresh);
    return () => {
      received?.remove();
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
      void supabase.removeChannel(channel);
    };
  }, [userId, refresh]);

  useEffect(() => {
    if (ready) AsyncStorage.setItem(CACHE_KEY, JSON.stringify(serverGroups)).catch(() => {});
  }, [serverGroups, ready]);

  // Once signed in, register this device for push notifications (asks for permission once).
  useEffect(() => {
    if (userId) void registerForPushNotifications();
  }, [userId]);

  // Tell the server who I am in each group ("¿Quién eres?"), so "te han pagado" reaches me.
  // Also covers choices made before this was stored on the server.
  useEffect(() => {
    if (!userId || status !== 'online') return;
    for (const g of groups) {
      const memberId = me[g.id];
      if (!memberId || g.serverMe === memberId || !g.members.some((m) => m.id === memberId)) continue;
      const key = `${g.id}:${memberId}`;
      if (sentMe.current.has(key)) continue;
      sentMe.current.add(key);
      // The request is only sent on then/await. If it fails, the next refresh tries again.
      supabase
        .from('group_access')
        .update({ member_id: memberId })
        .eq('group_id', g.id)
        .eq('user_id', userId)
        .then(({ error }) => {
          if (error) sentMe.current.delete(key);
        });
    }
  }, [groups, me, userId, status]);

  /** For changes that need a connection: applied right away, and rolled back if the server fails. */
  const mutate = async (change: (gs: Group[]) => Group[], server: () => Promise<Result>) => {
    const previous = serverGroups;
    setServerGroups(change);
    let failed = false;
    try {
      failed = Boolean((await server()).error);
    } catch {
      failed = true;
    }
    if (failed) {
      setServerGroups(previous);
      Alert.alert(t('groupsStore.saveFailedTitle'), t('groupsStore.saveFailedMessage'));
      void refresh();
    }
    return !failed;
  };

  /** For changes to expenses: applied right away, and sent now or when there is a connection. */
  const enqueue = (type: PendingChange['type'], groupId: string, expense: Expense) => {
    outbox.add({ id: newId(), type, groupId, expense });
    void sendPending();
  };

  const mapGroup = (id: string, fn: (g: Group) => Group) => (gs: Group[]) =>
    gs.map((g) => (g.id === id ? fn(g) : g));

  const setMe = (groupId: string, memberId: string) => {
    setMeMap((prev) => {
      const next = { ...prev, [groupId]: memberId };
      AsyncStorage.setItem(ME_KEY, JSON.stringify(next)).catch(() => {});
      return next;
    });
  };

  const value: GroupsContextValue = {
    ready,
    status,
    userId,
    groups,
    pendingCount: pending.length,
    pendingExpenses,
    me,
    refresh: sync,
    setMe,

    createGroup: async (input) => {
      const id = newId();
      const { error } = await createOnServer(id, input);
      if (error) throw new Error('create failed');
      await refresh();
      return id;
    },

    joinGroup: async (code) => {
      const { data, error } = await supabase.rpc('join_group', { p_code: code.trim() });
      if (error || typeof data !== 'string') throw new Error('invalid code');
      await refresh();
      return data;
    },

    getInviteCodes: async (id) => {
      const { data, error } = await supabase.rpc('get_invite_codes', { p_group_id: id }).single<{
        invite_code: string;
        viewer_invite_code: string;
      }>();
      if (error || !data) throw new Error('no invite codes');
      return { editor: data.invite_code, viewer: data.viewer_invite_code };
    },

    updateGroup: (id, input) => {
      const old = groups.find((g) => g.id === id);
      const removed = (old?.members ?? []).filter((m) => !input.members.some((x) => x.id === m.id));
      return mutate(mapGroup(id, (g) => ({ ...g, ...input })), () =>
        sequence(
          () => supabase
              .from('groups')
              .update({ name: input.name, currency: input.currency, emoji: input.emoji ?? null })
              .eq('id', id),
          () => supabase.from('members').upsert(input.members.map((m, i) => memberToRow(id, m, i))),
          () =>
            removed.length
              ? supabase.from('members').delete().in('id', removed.map((m) => m.id))
              : Promise.resolve({ error: null }),
        ),
      );
    },

    leaveGroup: (id) =>
      mutate(
        (gs) => gs.filter((g) => g.id !== id),
        async () => {
          const result = await supabase.rpc('leave_group', { p_group_id: id });
          if (!result.error) {
            outbox.dropGroup(id);
            setMeMap((prev) => {
              const { [id]: _removed, ...next } = prev;
              AsyncStorage.setItem(ME_KEY, JSON.stringify(next)).catch(() => {});
              return next;
            });
          }
          return result;
        },
      ),

    setMuted: (id, muted) =>
      mutate(
        mapGroup(id, (g) => ({ ...g, muted })),
        async () => supabase.from('group_access').update({ muted }).eq('group_id', id).eq('user_id', userId ?? ''),
      ),

    setArchived: (id, archived) =>
      mutate(
        mapGroup(id, (g) => ({ ...g, archived })),
        async () =>
          supabase.from('group_access').update({ archived }).eq('group_id', id).eq('user_id', userId ?? ''),
      ),

    deleteGroup: (id) =>
      mutate(
        (gs) => gs.filter((g) => g.id !== id),
        async () => {
          const result = await supabase.rpc('delete_group', { p_group_id: id });
          if (!result.error) outbox.dropGroup(id);
          return result;
        },
      ),

    addMember: async (groupId, name) => {
      const group = groups.find((g) => g.id === groupId);
      if (!group) return null;
      const member: Member = { id: newId(), name: name.trim(), color: nextColor(group.members) };
      const ok = await mutate(
        mapGroup(groupId, (g) => ({ ...g, members: [...g.members, member] })),
        async () => supabase.from('members').insert(memberToRow(groupId, member, group.members.length)),
      );
      return ok ? member.id : null;
    },

    addCategory: async (groupId, input) => {
      const category: Category = { id: newId(), emoji: input.emoji.trim(), name: input.name.trim() };
      const ok = await mutate(
        mapGroup(groupId, (g) => ({ ...g, categories: [...(g.categories ?? []), category] })),
        async () => supabase.from('categories').insert(categoryToRow(groupId, category)),
      );
      return ok ? category.id : null;
    },

    deleteCategory: (groupId, categoryId) =>
      mutate(
        mapGroup(groupId, (g) => ({ ...g, categories: (g.categories ?? []).filter((c) => c.id !== categoryId) })),
        async () => supabase.from('categories').delete().eq('id', categoryId),
      ),

    addRecurring: async (groupId, input) => {
      const day = new Date(input.date).getDate();
      const first = dateKey(new Date(input.date));
      const plan = planRecurrence(first, day, dateKey(new Date()));
      const { date: _date, recurringId: _rid, ...fields } = input;
      const rule: RecurringExpense = { ...fields, id: newId(), dayOfMonth: day, nextDate: plan.nextDate, active: true };
      // The rule first: the first expense points to it.
      const ok = await mutate(
        mapGroup(groupId, (g) => ({ ...g, recurring: [...(g.recurring ?? []), rule] })),
        async () => supabase.from('recurring_expenses').insert(recurringToRow(groupId, rule)),
      );
      if (!ok) return false;
      if (!plan.createNow) return true;
      enqueue('add', groupId, { ...input, id: newId(), recurringId: rule.id });
      return true;
    },

    setRecurringActive: (groupId, id, active) => {
      const rule = groups.find((g) => g.id === groupId)?.recurring?.find((r) => r.id === id);
      const nextDate = active && rule ? resumeDate(dateKey(new Date()), rule.dayOfMonth) : rule?.nextDate;
      return mutate(
        mapGroup(groupId, (g) => ({
          ...g,
          recurring: (g.recurring ?? []).map((r) =>
            r.id === id ? { ...r, active, nextDate: nextDate ?? r.nextDate, lastError: null } : r,
          ),
        })),
        async () =>
          supabase
            .from('recurring_expenses')
            .update({ active, next_date: nextDate, last_error: null })
            .eq('id', id),
      );
    },

    deleteRecurring: (groupId, id) =>
      mutate(
        mapGroup(groupId, (g) => ({
          ...g,
          recurring: (g.recurring ?? []).filter((r) => r.id !== id),
          expenses: g.expenses.map((e) => (e.recurringId === id ? { ...e, recurringId: null } : e)),
        })),
        async () => supabase.from('recurring_expenses').delete().eq('id', id),
      ),

    importGroup: async (backup) => {
      const plan = planImport(backup, newId);
      const id = newId();
      const none = () => Promise.resolve({ error: null });
      const { error } = await sequence(
        () =>
          supabase.rpc('create_group', {
            p_id: id,
            p_name: plan.name,
            p_currency: plan.currency,
            p_members: plan.members.map(memberToRpc),
            p_emoji: plan.emoji,
            p_type: plan.type,
          }),
        () =>
          plan.categories.length
            ? supabase.from('categories').insert(plan.categories.map((c) => categoryToRow(id, c)))
            : none(),
        // Rules before expenses: expenses created by a rule point to it.
        () =>
          plan.recurring.length
            ? supabase.from('recurring_expenses').insert(plan.recurring.map((r) => recurringToRow(id, r)))
            : none(),
        () =>
          plan.expenses.length
            ? supabase.from('expenses').insert(plan.expenses.map((e) => expenseToRow(id, e)))
            : none(),
      );
      if (error) {
        // Don't leave half a group behind (I'm its creator, so I can delete it).
        await supabase.rpc('delete_group', { p_group_id: id });
        throw new Error('import failed');
      }
      await refresh();
      return id;
    },

    addExpense: (groupId, input) => {
      const expense: Expense = { id: newId(), ...input };
      enqueue('add', groupId, expense);
      return expense;
    },

    restoreExpense: (groupId, expense) => enqueue('add', groupId, expense),

    updateExpense: (groupId, expenseId, input) => enqueue('update', groupId, { id: expenseId, ...input }),

    deleteExpense: (groupId, expense) => enqueue('delete', groupId, expense),
  };

  return <GroupsContext.Provider value={value}>{children}</GroupsContext.Provider>;
}

export function useGroups(): GroupsContextValue {
  const ctx = useContext(GroupsContext);
  if (!ctx) throw new Error('useGroups must be used inside <GroupsProvider>');
  return ctx;
}

export function useGroup(id: string | undefined): Group | undefined {
  return useGroups().groups.find((g) => g.id === id);
}

/** The member id this device has chosen as "me" in the group, if any. */
export function useMe(groupId: string | undefined): string | undefined {
  const { me, groups } = useGroups();
  const memberId = groupId ? me[groupId] : undefined;
  const group = groups.find((g) => g.id === groupId);
  return group?.members.some((m) => m.id === memberId) ? memberId : undefined;
}
