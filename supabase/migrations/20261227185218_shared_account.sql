-- Shared account groups (type 'pot'): several people put money into one account and expenses
-- are paid from it.
--
-- The account is one more row in `members`, marked with is_pot, so balances, checks and older app
-- versions keep working:
--   - contribution: a transfer from a person to the account;
--   - withdrawal:   a transfer from the account to a person;
--   - expense:      paid by the account (or by a person out of pocket), split among people.
-- What is left in the account is the opposite of its balance.

alter table public.groups drop constraint groups_type_check;
alter table public.groups
  add constraint groups_type_check check (type in ('expenses', 'loan', 'pot'));

alter table public.members
  -- The account itself, not a person. Exactly one per 'pot' group.
  add column is_pot boolean not null default false,
  -- Default weight in new expenses of a 'pot' group (2 counts double; 0 is left out).
  add column default_weight integer not null default 1 check (default_weight between 0 and 1000);

create unique index members_one_pot_per_group on public.members (group_id) where is_pot;

-- The account can't be removed, changed into a person or added to other types of group.
create function private.protect_pot_member()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    -- When the whole group is being deleted, its row is already gone.
    if old.is_pot and exists (select 1 from public.groups where id = old.group_id) then
      raise exception 'the shared account cannot be removed' using errcode = '23514';
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' and (
    new.is_pot is distinct from old.is_pot or (old.is_pot and new.group_id <> old.group_id)
  ) then
    raise exception 'is_pot cannot change' using errcode = '23514';
  end if;
  if new.is_pot and not exists (select 1 from public.groups where id = new.group_id and type = 'pot') then
    raise exception 'only shared account groups have an account' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke execute on function private.protect_pot_member() from public, anon, authenticated;

create trigger members_protect_pot
  before insert or update or delete on public.members
  for each row execute function private.protect_pot_member();

-- Same as before, plus is_pot and default_weight for each member.
create or replace function public.create_group(
  p_id text,
  p_name text,
  p_currency text,
  p_members jsonb,
  p_emoji text default null,
  p_type text default 'expenses'
)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_code text;
begin
  if (select auth.uid()) is null then
    raise exception 'not authenticated';
  end if;

  select invite_code into v_code from public.groups where id = p_id;
  if v_code is not null then
    if not private.can_write_group(p_id) then
      raise exception 'group id already in use' using errcode = '23505';
    end if;
  else
    v_code := private.new_invite_code();
    insert into public.groups (id, name, currency, invite_code, viewer_invite_code, emoji, created_by, type)
      values (
        p_id, p_name, p_currency, v_code, private.new_invite_code(),
        nullif(trim(p_emoji), ''), (select auth.uid()), coalesce(p_type, 'expenses')
      );
    insert into public.group_access (group_id, user_id, role) values (p_id, (select auth.uid()), 'editor');
  end if;

  insert into public.members (id, group_id, name, position, color, is_pot, default_weight)
    select m ->> 'id', p_id, m ->> 'name', (t.ord - 1)::int, nullif(m ->> 'color', ''),
      coalesce((m ->> 'is_pot')::boolean, false), coalesce((m ->> 'default_weight')::integer, 1)
    from jsonb_array_elements(p_members) with ordinality as t(m, ord)
  on conflict (id) do nothing;

  if p_type = 'pot' and not exists (select 1 from public.members where group_id = p_id and is_pot) then
    raise exception 'a shared account group needs its account' using errcode = '23514';
  end if;

  return v_code;
end;
$$;

-- ─── Notifications ──────────────────────────────────────────────────────────
-- The account belongs to everyone, so the whole group hears about every movement in it:
-- expenses, contributions and withdrawals (as always, except whoever recorded it).

create function private.push_pot_body(p_person text, p_money text, p_contribution boolean, p_locale text)
returns text
language sql immutable set search_path = ''
as $$
  select case p_locale
    when 'en' then case when p_contribution
      then '📥 ' || coalesce(p_person, 'Someone') || ' put ' || p_money || ' into the account'
      else '📤 ' || coalesce(p_person, 'Someone') || ' took ' || p_money || ' out of the account' end
    when 'eu' then case when p_contribution
      then '📥 ' || coalesce(p_person, 'Norbait') || ': ' || p_money || ' sartu ditu kontuan'
      else '📤 ' || coalesce(p_person, 'Norbait') || ': ' || p_money || ' atera ditu kontutik' end
    else case when p_contribution
      then '📥 ' || coalesce(p_person, 'Alguien') || ' ha metido ' || p_money || ' en la cuenta'
      else '📤 ' || coalesce(p_person, 'Alguien') || ' ha sacado ' || p_money || ' de la cuenta' end
  end;
$$;
revoke execute on function private.push_pot_body(text, text, boolean, text) from public, anon, authenticated;

create or replace function private.notify_new_expense()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_group public.groups;
  v_payer text;
  v_payer_count integer := 1;
  v_pot text;
  v_contribution boolean;
  v_withdrawal boolean;
  v_title text;
  v_messages jsonb;
begin
  select * into v_group from public.groups where id = new.group_id;
  v_title := coalesce(v_group.emoji, '👥') || ' ' || v_group.name;

  select id into v_pot from public.members where group_id = new.group_id and is_pot;
  v_contribution := coalesce(new.kind = 'transfer' and new.split_among[1] = v_pot, false);
  v_withdrawal := coalesce(new.kind = 'transfer' and new.paid_by = v_pot, false);

  -- Who paid, or who received an income: the several members in `payers` (largest amount
  -- first), or just `paid_by`.
  if new.payers is not null and new.payers <> '{}'::jsonb then
    select string_agg(coalesce(m.name, '?'), ', ' order by (p.value)::integer desc, p.key), count(*)
      into v_payer, v_payer_count
    from jsonb_each_text(new.payers) as p(key, value)
    left join public.members m on m.id = p.key;
  else
    -- In a withdrawal the payer is the account: the person is whoever gets the money.
    select name into v_payer from public.members
      where id = case when v_withdrawal then new.split_among[1] else new.paid_by end;
  end if;

  -- Devices of the group's users who should hear about it, with their language.
  with recipients as (
    select distinct t.token, t.locale
    from public.group_access a
    join public.push_tokens t on t.user_id = a.user_id
    where a.group_id = new.group_id
      and not a.muted
      and (new.created_by is null or a.user_id <> new.created_by)
      and case new.kind
        when 'transfer' then v_contribution or v_withdrawal or a.member_id = new.split_among[1]
        -- An income: its owners, except whoever received it. `payers` is usually null.
        when 'income' then a.member_id = any (new.split_among)
          and a.member_id <> new.paid_by
          and not coalesce(new.payers ? a.member_id, false)
        else true
      end
  )
  select jsonb_agg(jsonb_build_object(
      'to', r.token,
      'title', v_title,
      'body', case when v_contribution or v_withdrawal
        then private.push_pot_body(
          v_payer, private.format_money(new.amount, v_group.currency, r.locale), v_contribution, r.locale)
        else private.push_body(
          new.kind, new.title, private.format_money(new.amount, v_group.currency, r.locale), v_payer,
          v_payer_count, cardinality(new.split_among) = 1, new.recurring_id is not null, r.locale)
      end,
      'data', jsonb_build_object('groupId', new.group_id),
      'sound', 'default',
      'channelId', 'default',
      'priority', 'high'
    ) order by r.token)
  into v_messages
  from recipients r;

  if v_messages is null then
    return new;
  end if;

  -- Expo accepts up to 100 messages per request.
  for i in 0 .. jsonb_array_length(v_messages) - 1 by 100 loop
    perform net.http_post(
      url := 'https://exp.host/--/api/v2/push/send',
      body := (
        select jsonb_agg(e.m order by e.n)
        from jsonb_array_elements(v_messages) with ordinality as e(m, n)
        where e.n > i and e.n <= i + 100
      ),
      headers := '{"Content-Type": "application/json", "Accept": "application/json"}'::jsonb
    );
  end loop;
  return new;
exception when others then
  -- Notifications must never stop an expense from being saved.
  raise warning 'push notification not sent: %', sqlerrm;
  return new;
end;
$$;
