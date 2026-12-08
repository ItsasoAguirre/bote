-- An income can now be received by several members (the app stores them in `payers`, like an
-- expense paid by several). No table changes: only the push notification needs to know.
--  - It names everyone who received (or paid), not just the main one.
--  - Nobody who received part of an income is told that someone "received it for them".

-- push_body gains p_payer_count: p_payer is the list of names, and Spanish and Basque word it
-- differently for one or several.
drop function private.push_body(text, text, text, text, boolean, boolean, text);

create function private.push_body(
  p_kind text, p_title text, p_money text, p_payer text, p_payer_count integer,
  p_single_owner boolean, p_recurring boolean, p_locale text
)
returns text
language sql immutable set search_path = ''
as $$
  select case p_locale
    when 'en' then case
      when p_kind = 'transfer' then coalesce(p_payer, 'Someone') || ' paid you ' || p_money
      when p_kind = 'income' and p_single_owner and p_payer_count = 1 then
        coalesce(p_payer, 'Someone') || ' received ' || p_money || ' for you · ' || p_title
      when p_kind = 'income' then '💰 ' || p_title || ' · ' || p_money || ' (received by ' || coalesce(p_payer, '?') || ')'
      else case when p_recurring then '🔁 ' else '' end
        || p_title || ' · ' || p_money || ' (paid by ' || coalesce(p_payer, '?') || ')'
    end
    when 'eu' then case
      when p_kind = 'transfer' then coalesce(p_payer, 'Norbait') || ': ' || p_money || ' ordaindu dizu'
      when p_kind = 'income' and p_single_owner and p_payer_count = 1 then
        coalesce(p_payer, 'Norbait') || ': ' || p_money || ' jaso du zuretzat · ' || p_title
      when p_kind = 'income' then '💰 ' || p_title || ' · ' || p_money
        || case when p_payer_count > 1 then ' (jasotzaileak: ' else ' (jasotzailea: ' end || coalesce(p_payer, '?') || ')'
      else case when p_recurring then '🔁 ' else '' end || p_title || ' · ' || p_money
        || case when p_payer_count > 1 then ' (ordaintzaileak: ' else ' (ordaintzailea: ' end || coalesce(p_payer, '?') || ')'
    end
    else case
      when p_kind = 'transfer' then coalesce(p_payer, 'Alguien') || ' te ha pagado ' || p_money
      when p_kind = 'income' and p_single_owner and p_payer_count = 1 then
        coalesce(p_payer, 'Alguien') || ' ha recibido ' || p_money || ' para ti · ' || p_title
      when p_kind = 'income' then '💰 ' || p_title || ' · ' || p_money
        || case when p_payer_count > 1 then ' (lo recibieron ' else ' (lo recibió ' end || coalesce(p_payer, '?') || ')'
      else case when p_recurring then '🔁 ' else '' end || p_title || ' · ' || p_money
        || case when p_payer_count > 1 then ' (pagaron ' else ' (pagó ' end || coalesce(p_payer, '?') || ')'
    end
  end;
$$;
revoke execute on function private.push_body(text, text, text, text, integer, boolean, boolean, text) from public, anon, authenticated;

create or replace function private.notify_new_expense()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_group public.groups;
  v_payer text;
  v_payer_count integer := 1;
  v_title text;
  v_messages jsonb;
begin
  select * into v_group from public.groups where id = new.group_id;
  v_title := coalesce(v_group.emoji, '👥') || ' ' || v_group.name;

  -- Who paid, or who received an income: the several members in `payers` (largest amount
  -- first), or just `paid_by`.
  if new.payers is not null and new.payers <> '{}'::jsonb then
    select string_agg(coalesce(m.name, '?'), ', ' order by (p.value)::integer desc, p.key), count(*)
      into v_payer, v_payer_count
    from jsonb_each_text(new.payers) as p(key, value)
    left join public.members m on m.id = p.key;
  else
    select name into v_payer from public.members where id = new.paid_by;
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
        when 'transfer' then a.member_id = new.split_among[1]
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
      'body', private.push_body(
        new.kind, new.title, private.format_money(new.amount, v_group.currency, r.locale), v_payer,
        v_payer_count, cardinality(new.split_among) = 1, new.recurring_id is not null, r.locale),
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
