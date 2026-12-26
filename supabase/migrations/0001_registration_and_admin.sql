create table public.tournament (
  id boolean primary key default true check (id),
  status text not null default 'registration'
    check (status in ('registration', 'running', 'complete'))
);

insert into public.tournament (id, status)
values (true, 'registration')
on conflict (id) do nothing;

create table public.players (
  id uuid primary key default gen_random_uuid(),
  display_name text not null check (char_length(display_name) between 1 and 32),
  normalized_name text not null unique,
  password_hash text not null,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'withdrawn')),
  created_at timestamptz not null default now()
);

alter table public.tournament enable row level security;
alter table public.players enable row level security;

revoke all on public.tournament, public.players from anon, authenticated;
grant all on public.tournament, public.players to service_role;

create or replace function public.register_player(
  p_display_name text,
  p_normalized_name text,
  p_password_hash text
)
returns setof public.players
language plpgsql
security definer
set search_path = public
as $$
declare
  current_status text;
  approved_count integer;
begin
  select status into current_status
  from public.tournament
  where id = true
  for update;

  if current_status <> 'registration' then
    raise exception 'registration_closed' using errcode = 'P0001';
  end if;

  return query
    insert into public.players (display_name, normalized_name, password_hash)
    values (p_display_name, p_normalized_name, p_password_hash)
    returning *;
end;
$$;

create or replace function public.approve_player(p_player_id uuid)
returns setof public.players
language plpgsql
security definer
set search_path = public
as $$
declare
  current_status text;
  approved_count integer;
begin
  select status into current_status
  from public.tournament
  where id = true
  for update;

  if current_status <> 'registration' then
    return;
  end if;

  select count(*) into approved_count
  from public.players
  where status = 'approved';

  if approved_count >= 15 then
    return;
  end if;

  return query
    update public.players
    set status = 'approved'
    where id = p_player_id and status = 'pending'
    returning *;
end;
$$;

create or replace function public.start_tournament()
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  current_status text;
  approved_count integer;
begin
  select status into current_status
  from public.tournament
  where id = true
  for update;

  if current_status <> 'registration' then
    return 'already_started';
  end if;

  select count(*) into approved_count
  from public.players
  where status = 'approved';

  if approved_count < 7 then
    return 'not_enough_approved';
  end if;

  if approved_count > 15 then
    return 'max_players_exceeded';
  end if;

  update public.tournament set status = 'running' where id = true;
  return 'started';
end;
$$;

revoke all on function public.register_player(text, text, text) from public, anon, authenticated;
revoke all on function public.approve_player(uuid) from public, anon, authenticated;
revoke all on function public.start_tournament() from public, anon, authenticated;
grant execute on function public.register_player(text, text, text) to service_role;
grant execute on function public.approve_player(uuid) to service_role;
grant execute on function public.start_tournament() to service_role;
