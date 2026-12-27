-- Surprises: now and then, a member sees a small drawing when opening the group.
--
-- Turned on by hand, one row per member, from the SQL Editor (there is no screen for it). The app
-- can't write here, and only the device that is that member in the group can read the row: nobody
-- else in the group can tell that it exists.

create table public.member_surprises (
  member_id text primary key references public.members (id) on delete cascade,
  -- Shown inside a heart, besides the drawings that come with the app.
  phrases   text[] not null default '{}',
  -- After one is shown, the next waits a random number of days between these two.
  min_days  integer not null default 7 check (min_days >= 0),
  max_days  integer not null default 21,
  check (max_days >= min_days)
);

alter table public.member_surprises enable row level security;

create policy "read own surprises" on public.member_surprises
  for select to authenticated using (
    exists (
      select 1 from public.group_access a
      where a.member_id = member_surprises.member_id and a.user_id = (select auth.uid())
    )
  );

revoke all on table public.member_surprises from anon, authenticated;
grant select on public.member_surprises to authenticated;
