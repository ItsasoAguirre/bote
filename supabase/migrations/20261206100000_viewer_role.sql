-- Read-only members ("viewers").
-- Each group has two invite codes: invite_code (joins as editor) and viewer_invite_code
-- (joins as viewer). Viewers can read everything but only change their own access row
-- (archived, muted, member_id) and leave.
--
-- Phase 1 of 2. Codes are now handed out by get_invite_codes(), only to editors, and the
-- app no longer reads groups.invite_code. App versions released before this still select
-- invite_code, so it stays readable for now. That means a viewer who calls the API by hand
-- can still find the editor code. Phase 2 (once old versions are gone) removes select on
-- both code columns.

-- ─── Columns ────────────────────────────────────────────────────────────────

alter table public.group_access
  add column role text not null default 'editor' check (role in ('editor', 'viewer'));

alter table public.groups add column viewer_invite_code text unique;

-- A code not used by any group, as either kind.
create function private.new_invite_code()
returns text
language plpgsql volatile set search_path = ''
as $$
declare
  v_code text;
begin
  loop
    v_code := upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8));
    exit when not exists (
      select 1 from public.groups where invite_code = v_code or viewer_invite_code = v_code
    );
  end loop;
  return v_code;
end;
$$;
revoke execute on function private.new_invite_code() from public, anon, authenticated;

do $$
declare
  g record;
begin
  for g in select id from public.groups where viewer_invite_code is null loop
    update public.groups set viewer_invite_code = private.new_invite_code() where id = g.id;
  end loop;
end;
$$;

alter table public.groups alter column viewer_invite_code set not null;

-- ─── Write check ─────────────────────────────────────────────────────────────

create function private.can_write_group(gid text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.group_access
    where group_id = gid and user_id = (select auth.uid()) and role = 'editor'
  );
$$;
revoke execute on function private.can_write_group(text) from public, anon;
grant execute on function private.can_write_group(text) to authenticated;

-- ─── Policies: read with access, write only as editor ────────────────────────

drop policy "edit joined groups" on public.groups;
create policy "edit joined groups" on public.groups
  for update to authenticated
  using (private.can_write_group(id)) with check (private.can_write_group(id));

do $$
declare
  t record;
begin
  for t in
    select * from (values
      ('members',            'members of joined groups'),
      ('categories',         'categories of joined groups'),
      ('expenses',           'expenses of joined groups'),
      ('recurring_expenses', 'recurring of joined groups')
    ) as v(tbl, old_policy)
  loop
    execute format('drop policy %I on public.%I', t.old_policy, t.tbl);
    execute format(
      'create policy "read %1$s" on public.%1$I for select to authenticated
         using (private.has_group_access(group_id))', t.tbl);
    execute format(
      'create policy "insert %1$s" on public.%1$I for insert to authenticated
         with check (private.can_write_group(group_id))', t.tbl);
    execute format(
      'create policy "update %1$s" on public.%1$I for update to authenticated
         using (private.can_write_group(group_id)) with check (private.can_write_group(group_id))', t.tbl);
    execute format(
      'create policy "delete %1$s" on public.%1$I for delete to authenticated
         using (private.can_write_group(group_id))', t.tbl);
  end loop;
end;
$$;

-- ─── Functions ───────────────────────────────────────────────────────────────

-- Same as the baseline, plus the viewer code. Retrying is only allowed for editors
-- (the retry path inserts members).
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

  insert into public.members (id, group_id, name, position, color)
    select m ->> 'id', p_id, m ->> 'name', (t.ord - 1)::int, nullif(m ->> 'color', '')
    from jsonb_array_elements(p_members) with ordinality as t(m, ord)
  on conflict (id) do nothing;

  return v_code;
end;
$$;

-- The role comes from the code used. Joining again with the editor code upgrades a viewer;
-- the viewer code never downgrades an editor.
create or replace function public.join_group(p_code text)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_id text;
  v_role text;
begin
  if (select auth.uid()) is null then
    raise exception 'not authenticated';
  end if;
  select id, case when invite_code = upper(trim(p_code)) then 'editor' else 'viewer' end
    into v_id, v_role
    from public.groups
    where invite_code = upper(trim(p_code)) or viewer_invite_code = upper(trim(p_code));
  if v_id is null then
    raise exception 'invalid invite code' using errcode = 'P0002';
  end if;
  insert into public.group_access (group_id, user_id, role) values (v_id, (select auth.uid()), v_role)
    on conflict (group_id, user_id) do update set role = 'editor'
      where excluded.role = 'editor';
  return v_id;
end;
$$;

-- Both invite codes, for editors only.
create function public.get_invite_codes(p_group_id text)
returns table (invite_code text, viewer_invite_code text)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.can_write_group(p_group_id) then
    raise exception 'only editors can see the invite codes' using errcode = '42501';
  end if;
  return query
    select g.invite_code, g.viewer_invite_code from public.groups g where g.id = p_group_id;
end;
$$;
revoke execute on function public.get_invite_codes(text) from public, anon, service_role;
grant execute on function public.get_invite_codes(text) to authenticated;
