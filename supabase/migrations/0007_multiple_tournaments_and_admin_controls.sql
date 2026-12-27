create table public.tournaments (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (char_length(name) between 1 and 64),
  status text not null default 'registration'
    check (status in ('registration', 'running', 'complete')),
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

insert into public.tournaments (id, name, status)
select
  '00000000-0000-4000-8000-000000000001'::uuid,
  'Friends Chess Championship',
  status
from public.tournament
where id = true
on conflict (id) do nothing;

alter table public.players
  add column deleted_at timestamptz;

create table public.tournament_players (
  tournament_id uuid not null references public.tournaments(id),
  player_id uuid not null references public.players(id),
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'withdrawn')),
  created_at timestamptz not null default now(),
  primary key (tournament_id, player_id)
);

insert into public.tournament_players (
  tournament_id,
  player_id,
  status,
  created_at
)
select
  '00000000-0000-4000-8000-000000000001'::uuid,
  id,
  status,
  created_at
from public.players;

alter table public.rounds
  add column tournament_id uuid not null
    default '00000000-0000-4000-8000-000000000001'::uuid
    references public.tournaments(id);

alter table public.games
  add column tournament_id uuid not null
    default '00000000-0000-4000-8000-000000000001'::uuid
    references public.tournaments(id);

alter table public.rounds
  drop constraint rounds_round_number_key;

alter table public.rounds
  add constraint rounds_tournament_round_number_key
    unique (tournament_id, round_number);

drop index public.games_no_repeat_opponents;
create unique index games_no_repeat_opponents
  on public.games (
    tournament_id,
    least(white_player_id, black_player_id),
    greatest(white_player_id, black_player_id)
  )
  where black_player_id is not null;

drop index public.games_one_bye_per_player;
create unique index games_one_bye_per_player
  on public.games (tournament_id, white_player_id)
  where black_player_id is null;

create index tournament_players_by_player
  on public.tournament_players (player_id, tournament_id);

alter table public.tournaments enable row level security;
alter table public.tournament_players enable row level security;

revoke all on public.tournaments, public.tournament_players
  from anon, authenticated;
grant all on public.tournaments, public.tournament_players to service_role;
grant all on public.players to service_role;

create or replace function public.register_player_for_tournament(
  p_tournament_id uuid,
  p_display_name text,
  p_normalized_name text,
  p_password_hash text
)
returns table (
  player_id uuid,
  display_name text,
  status text,
  created_at timestamptz,
  account_deleted boolean
)
language plpgsql
security definer
set search_path = public
as $$
declare
  event_status text;
  player_row public.players%rowtype;
  inserted_count integer;
begin
  select tournament_row.status into event_status
  from public.tournaments tournament_row
  where tournament_row.id = p_tournament_id
  for update;

  if not found then
    raise exception 'tournament_not_found' using errcode = 'P0001';
  end if;
  if event_status <> 'registration' then
    raise exception 'registration_closed' using errcode = 'P0001';
  end if;

  insert into public.players (
    display_name,
    normalized_name,
    password_hash
  )
  values (
    p_display_name,
    p_normalized_name,
    p_password_hash
  )
  on conflict (normalized_name) do nothing;

  select * into player_row
  from public.players
  where normalized_name = p_normalized_name
  for update;

  if not found then
    raise exception 'player_account_not_found' using errcode = 'P0001';
  end if;
  if player_row.deleted_at is not null then
    raise exception 'player_account_deleted' using errcode = 'P0001';
  end if;

  insert into public.tournament_players (
    tournament_id,
    player_id,
    status
  )
  values (
    p_tournament_id,
    player_row.id,
    'pending'
  )
  on conflict (tournament_id, player_id) do nothing;
  get diagnostics inserted_count = row_count;

  if inserted_count = 0 then
    raise exception 'already_registered_for_tournament' using errcode = 'P0001';
  end if;

  return query
    select
      player_row.id,
      player_row.display_name,
      member.status,
      member.created_at,
      player_row.deleted_at is not null
    from public.tournament_players member
    where member.tournament_id = p_tournament_id
      and member.player_id = player_row.id;
end;
$$;

create or replace function public.approve_tournament_player(
  p_tournament_id uuid,
  p_player_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  event_status text;
  approved_count integer;
begin
  select status into event_status
  from public.tournaments
  where id = p_tournament_id
  for update;

  if not found or event_status <> 'registration' then
    return false;
  end if;

  select count(*) into approved_count
  from public.tournament_players
  where tournament_id = p_tournament_id and status = 'approved';

  if approved_count >= 15 then
    return false;
  end if;

  update public.tournament_players
  set status = 'approved'
  where tournament_id = p_tournament_id
    and player_id = p_player_id
    and status = 'pending'
    and exists (
      select 1 from public.players
      where id = p_player_id and deleted_at is null
    );
  return found;
end;
$$;

create or replace function public.start_tournament_for_event(
  p_tournament_id uuid
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  event_status text;
  approved_count integer;
begin
  select status into event_status
  from public.tournaments
  where id = p_tournament_id
  for update;

  if not found or event_status <> 'registration' then
    return 'already_started';
  end if;

  select count(*) into approved_count
  from public.tournament_players
  where tournament_id = p_tournament_id and status = 'approved';

  if approved_count < 15 then
    return 'not_enough_approved';
  end if;
  if approved_count > 15 then
    return 'max_players_exceeded';
  end if;

  update public.tournaments
  set status = 'running'
  where id = p_tournament_id;
  return 'started';
end;
$$;

create or replace function public.end_tournament(
  p_tournament_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  event_status text;
begin
  select status into event_status
  from public.tournaments
  where id = p_tournament_id
  for update;

  if not found or event_status = 'complete' then
    return false;
  end if;

  if exists (
    select 1
    from public.rounds round_row
    join public.games game_row on game_row.round_id = round_row.id
    where round_row.tournament_id = p_tournament_id
      and (game_row.status <> 'complete' or game_row.result is null)
  ) then
    return false;
  end if;

  update public.tournaments
  set status = 'complete', completed_at = now()
  where id = p_tournament_id;
  return true;
end;
$$;

create or replace function public.publish_tournament_round(
  p_tournament_id uuid,
  p_round_number integer,
  p_pairs jsonb,
  p_byes uuid[]
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  event_status text;
  player_count integer;
  previous_round integer;
  round_id uuid;
  pairing jsonb;
  white_id uuid;
  black_id uuid;
  bye_id uuid;
  game_id uuid;
  entry_count integer;
  distinct_entry_count integer;
begin
  select status into event_status
  from public.tournaments
  where id = p_tournament_id
  for update;

  if not found or event_status <> 'running' then
    raise exception 'tournament_not_running' using errcode = 'P0001';
  end if;

  select coalesce(max(round_number), 0) into previous_round
  from public.rounds
  where tournament_id = p_tournament_id;

  if p_round_number <> previous_round + 1 or p_round_number > 7 then
    raise exception 'invalid_round_number' using errcode = 'P0001';
  end if;

  if previous_round > 0 and exists (
    select 1 from public.rounds
    where tournament_id = p_tournament_id
      and round_number = previous_round
      and status <> 'complete'
  ) then
    raise exception 'previous_round_results_missing' using errcode = 'P0001';
  end if;

  select count(*) into player_count
  from public.tournament_players
  where tournament_id = p_tournament_id and status = 'approved';

  if player_count < 7 or player_count > 15 then
    raise exception 'invalid_approved_player_count' using errcode = 'P0001';
  end if;

  if jsonb_typeof(p_pairs) is distinct from 'array' then
    raise exception 'invalid_pairing_count' using errcode = 'P0001';
  end if;
  if jsonb_array_length(p_pairs) <> floor(player_count / 2.0)::integer
    or coalesce(cardinality(p_byes), 0) <> player_count % 2 then
    raise exception 'invalid_pairing_count' using errcode = 'P0001';
  end if;

  with entries as (
    select value->>'white' as player_id
    from jsonb_array_elements(p_pairs)
    union all
    select value->>'black'
    from jsonb_array_elements(p_pairs)
    union all
    select unnest(coalesce(p_byes, '{}'::uuid[]))::text
  )
  select count(*), count(distinct player_id)
  into entry_count, distinct_entry_count
  from entries;

  if entry_count <> player_count or distinct_entry_count <> player_count then
    raise exception 'pairings_must_include_each_player_once' using errcode = 'P0001';
  end if;

  if exists (
    with entries as (
      select value->>'white' as player_id from jsonb_array_elements(p_pairs)
      union all
      select value->>'black' from jsonb_array_elements(p_pairs)
      union all
      select unnest(coalesce(p_byes, '{}'::uuid[]))::text
    )
    select 1
    from entries entry_row
    left join public.tournament_players member
      on member.player_id = entry_row.player_id::uuid
      and member.tournament_id = p_tournament_id
      and member.status = 'approved'
    left join public.players account
      on account.id = member.player_id
    where member.player_id is null or account.deleted_at is not null
  ) then
    raise exception 'pairing_contains_unapproved_player' using errcode = 'P0001';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_pairs) pair
    where (pair->>'white')::uuid = (pair->>'black')::uuid
      or exists (
        select 1
        from public.games prior
        where prior.tournament_id = p_tournament_id
          and prior.black_player_id is not null
          and least(prior.white_player_id, prior.black_player_id)
            = least((pair->>'white')::uuid, (pair->>'black')::uuid)
          and greatest(prior.white_player_id, prior.black_player_id)
            = greatest((pair->>'white')::uuid, (pair->>'black')::uuid)
      )
  ) then
    raise exception 'repeat_opponent_pairing' using errcode = 'P0001';
  end if;

  if exists (
    select 1
    from unnest(coalesce(p_byes, '{}'::uuid[])) bye(player_id)
    join public.games prior
      on prior.tournament_id = p_tournament_id
      and prior.white_player_id = bye.player_id
      and prior.black_player_id is null
  ) then
    raise exception 'second_bye' using errcode = 'P0001';
  end if;

  insert into public.rounds (tournament_id, round_number)
  values (p_tournament_id, p_round_number)
  returning id into round_id;

  for pairing in select value from jsonb_array_elements(p_pairs)
  loop
    white_id := (pairing->>'white')::uuid;
    black_id := (pairing->>'black')::uuid;

    insert into public.games (
      tournament_id, round_id, white_player_id, black_player_id, fen
    )
    values (
      p_tournament_id, round_id, white_id, black_id,
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
    )
    returning id into game_id;

    insert into public.round_participants (round_id, player_id, game_id)
    values (round_id, white_id, game_id), (round_id, black_id, game_id);
  end loop;

  foreach bye_id in array coalesce(p_byes, '{}'::uuid[])
  loop
    insert into public.games (
      tournament_id, round_id, white_player_id, black_player_id, status, result,
      result_reason, ended_at, result_recorded_at
    )
    values (
      p_tournament_id, round_id, bye_id, null, 'complete', 'bye', 'bye', now(), now()
    )
    returning id into game_id;

    insert into public.round_participants (round_id, player_id, game_id)
    values (round_id, bye_id, game_id);
  end loop;

  return round_id;
end;
$$;

create or replace function public.withdraw_tournament_player(
  p_tournament_id uuid,
  p_player_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  event_status text;
begin
  select status into event_status
  from public.tournaments
  where id = p_tournament_id
  for update;

  if not found or event_status not in ('registration', 'running') then
    return false;
  end if;

  update public.tournament_players
  set status = 'withdrawn'
  where tournament_id = p_tournament_id
    and player_id = p_player_id
    and status = 'approved';
  return found;
end;
$$;

create or replace function public.reenroll_tournament_player(
  p_tournament_id uuid,
  p_player_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  event_status text;
begin
  select status into event_status
  from public.tournaments
  where id = p_tournament_id
  for update;

  if not found or event_status not in ('registration', 'running')
    or not exists (
      select 1 from public.players
      where id = p_player_id and deleted_at is null
    ) then
    return false;
  end if;

  update public.tournament_players
  set status = 'approved'
  where tournament_id = p_tournament_id
    and player_id = p_player_id
    and status = 'withdrawn';
  return found;
end;
$$;

create or replace function public.disable_player_account(
  p_player_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.players
  set deleted_at = coalesce(deleted_at, now()),
      status = 'withdrawn'
  where id = p_player_id;

  if not found then
    return false;
  end if;

  update public.tournament_players
  set status = 'withdrawn'
  where player_id = p_player_id
    and status in ('pending', 'approved');
  return true;
end;
$$;

revoke all on function public.register_player_for_tournament(uuid, text, text, text)
  from public, anon, authenticated;
revoke all on function public.approve_tournament_player(uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.start_tournament_for_event(uuid)
  from public, anon, authenticated;
revoke all on function public.end_tournament(uuid)
  from public, anon, authenticated;
revoke all on function public.publish_tournament_round(uuid, integer, jsonb, uuid[])
  from public, anon, authenticated;
revoke all on function public.withdraw_tournament_player(uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.reenroll_tournament_player(uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.disable_player_account(uuid)
  from public, anon, authenticated;

grant execute on function public.register_player_for_tournament(uuid, text, text, text)
  to service_role;
grant execute on function public.approve_tournament_player(uuid, uuid)
  to service_role;
grant execute on function public.start_tournament_for_event(uuid)
  to service_role;
grant execute on function public.end_tournament(uuid)
  to service_role;
grant execute on function public.publish_tournament_round(uuid, integer, jsonb, uuid[])
  to service_role;
grant execute on function public.withdraw_tournament_player(uuid, uuid)
  to service_role;
grant execute on function public.reenroll_tournament_player(uuid, uuid)
  to service_role;
grant execute on function public.disable_player_account(uuid)
  to service_role;

notify pgrst, 'reload schema';
