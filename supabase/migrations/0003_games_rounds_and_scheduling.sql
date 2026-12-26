create table public.rounds (
  id uuid primary key default gen_random_uuid(),
  round_number integer not null unique check (round_number between 1 and 7),
  status text not null default 'published'
    check (status in ('published', 'complete')),
  published_at timestamptz not null default now(),
  completed_at timestamptz
);

create table public.games (
  id uuid primary key default gen_random_uuid(),
  round_id uuid not null references public.rounds(id),
  white_player_id uuid not null references public.players(id),
  black_player_id uuid references public.players(id),
  status text not null default 'scheduled'
    check (status in ('scheduled', 'ready', 'active', 'complete')),
  result text check (result in ('white_win', 'draw', 'black_win', 'double_forfeit', 'bye')),
  result_reason text,
  fen text,
  ply integer not null default 0 check (ply >= 0),
  turn char(1) not null default 'w' check (turn in ('w', 'b')),
  white_time_ms integer not null default 600000 check (white_time_ms >= 0),
  black_time_ms integer not null default 600000 check (black_time_ms >= 0),
  white_ready_at timestamptz,
  black_ready_at timestamptz,
  started_at timestamptz,
  turn_started_at timestamptz,
  scheduled_at timestamptz,
  draw_offer_by uuid references public.players(id),
  ended_at timestamptz,
  result_recorded_at timestamptz,
  created_at timestamptz not null default now(),
  check (black_player_id is null or white_player_id <> black_player_id),
  check (
    (black_player_id is null and status = 'complete' and result = 'bye')
    or black_player_id is not null
  )
);

create table public.round_participants (
  round_id uuid not null references public.rounds(id),
  player_id uuid not null references public.players(id),
  game_id uuid not null references public.games(id),
  primary key (round_id, player_id),
  unique (game_id, player_id)
);

create unique index games_no_repeat_opponents
  on public.games (
    least(white_player_id, black_player_id),
    greatest(white_player_id, black_player_id)
  )
  where black_player_id is not null;

create unique index games_one_bye_per_player
  on public.games (white_player_id)
  where black_player_id is null;

create unique index games_one_bye_per_round
  on public.games (round_id)
  where black_player_id is null;

create table public.game_moves (
  game_id uuid not null references public.games(id),
  ply integer not null check (ply > 0),
  from_square text not null check (from_square ~ '^[a-h][1-8]$'),
  to_square text not null check (to_square ~ '^[a-h][1-8]$'),
  promotion text check (promotion in ('q', 'r', 'b', 'n')),
  san text not null,
  fen text not null,
  white_time_ms integer not null check (white_time_ms >= 0),
  black_time_ms integer not null check (black_time_ms >= 0),
  played_at timestamptz not null,
  primary key (game_id, ply)
);

create table public.schedule_proposals (
  id uuid primary key default gen_random_uuid(),
  game_id uuid not null references public.games(id),
  proposer_id uuid references public.players(id),
  proposed_at timestamptz not null,
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'countered', 'rejected')),
  created_at timestamptz not null default now()
);

create index schedule_proposals_pending
  on public.schedule_proposals (game_id, created_at desc)
  where status = 'pending';

alter table public.rounds enable row level security;
alter table public.games enable row level security;
alter table public.round_participants enable row level security;
alter table public.game_moves enable row level security;
alter table public.schedule_proposals enable row level security;

revoke all on public.rounds, public.games, public.round_participants,
  public.game_moves, public.schedule_proposals from anon, authenticated;
grant all on public.rounds, public.games, public.round_participants,
  public.game_moves, public.schedule_proposals to service_role;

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

create or replace function public.publish_round(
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
  tournament_status text;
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
  select status into tournament_status
  from public.tournament
  where id = true
  for update;

  if tournament_status <> 'running' then
    raise exception 'tournament_not_running' using errcode = 'P0001';
  end if;

  select coalesce(max(round_number), 0) into previous_round
  from public.rounds;

  if p_round_number <> previous_round + 1 or p_round_number > 7 then
    raise exception 'invalid_round_number' using errcode = 'P0001';
  end if;

  if previous_round > 0 and exists (
    select 1 from public.rounds
    where round_number = previous_round and status <> 'complete'
  ) then
    raise exception 'previous_round_results_missing' using errcode = 'P0001';
  end if;

  select count(*) into player_count
  from public.players
  where status = 'approved';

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
    from entries e
    left join public.players p on p.id::text = e.player_id
    where p.id is null or p.status <> 'approved'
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
        where prior.black_player_id is not null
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
      on prior.white_player_id = bye.player_id
      and prior.black_player_id is null
  ) then
    raise exception 'second_bye' using errcode = 'P0001';
  end if;

  insert into public.rounds (round_number)
  values (p_round_number)
  returning id into round_id;

  for pairing in select value from jsonb_array_elements(p_pairs)
  loop
    white_id := (pairing->>'white')::uuid;
    black_id := (pairing->>'black')::uuid;

    insert into public.games (
      round_id, white_player_id, black_player_id, fen
    )
    values (
      round_id, white_id, black_id,
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
    )
    returning id into game_id;

    insert into public.round_participants (round_id, player_id, game_id)
    values (round_id, white_id, game_id), (round_id, black_id, game_id);
  end loop;

  foreach bye_id in array coalesce(p_byes, '{}'::uuid[])
  loop
    insert into public.games (
      round_id, white_player_id, black_player_id, status, result,
      result_reason, ended_at, result_recorded_at
    )
    values (
      round_id, bye_id, null, 'complete', 'bye', 'bye', now(), now()
    )
    returning id into game_id;

    insert into public.round_participants (round_id, player_id, game_id)
    values (round_id, bye_id, game_id);
  end loop;

  return round_id;
end;
$$;

create or replace function public.mark_game_ready(
  p_game_id uuid,
  p_player_id uuid
)
returns setof public.games
language plpgsql
security definer
set search_path = public
as $$
declare
  game_row public.games%rowtype;
begin
  select * into game_row
  from public.games
  where id = p_game_id
  for update;

  if not found or game_row.black_player_id is null
    or p_player_id not in (game_row.white_player_id, game_row.black_player_id)
    or game_row.status not in ('scheduled', 'ready', 'active') then
    return;
  end if;

  update public.games
  set white_ready_at = case
        when p_player_id = white_player_id then coalesce(white_ready_at, now())
        else white_ready_at
      end,
      black_ready_at = case
        when p_player_id = black_player_id then coalesce(black_ready_at, now())
        else black_ready_at
      end,
      status = case
        when (white_ready_at is not null or p_player_id = white_player_id)
          and (black_ready_at is not null or p_player_id = black_player_id)
          then 'active'
        else 'ready'
      end,
      started_at = case
        when (white_ready_at is not null or p_player_id = white_player_id)
          and (black_ready_at is not null or p_player_id = black_player_id)
          then coalesce(started_at, now())
        else started_at
      end,
      turn_started_at = case
        when (white_ready_at is not null or p_player_id = white_player_id)
          and (black_ready_at is not null or p_player_id = black_player_id)
          then coalesce(turn_started_at, now())
        else turn_started_at
      end
  where id = p_game_id;

  return query select * from public.games where id = p_game_id;
end;
$$;

create or replace function public.apply_game_move(
  p_game_id uuid,
  p_player_id uuid,
  p_expected_ply integer,
  p_from_square text,
  p_to_square text,
  p_promotion text,
  p_san text,
  p_fen text,
  p_white_time_ms integer,
  p_black_time_ms integer,
  p_next_turn char(1),
  p_played_at timestamptz
)
returns setof public.games
language plpgsql
security definer
set search_path = public
as $$
declare
  game_row public.games%rowtype;
begin
  select * into game_row
  from public.games
  where id = p_game_id
  for update;

  if not found or game_row.status <> 'active'
    or game_row.ply <> p_expected_ply
    or (
      game_row.turn = 'w'
      and p_player_id <> game_row.white_player_id
    )
    or (
      game_row.turn = 'b'
      and p_player_id <> game_row.black_player_id
    )
    or p_white_time_ms < 0
    or p_black_time_ms < 0 then
    return;
  end if;

  insert into public.game_moves (
    game_id, ply, from_square, to_square, promotion, san, fen,
    white_time_ms, black_time_ms, played_at
  )
  values (
    p_game_id, p_expected_ply + 1, p_from_square, p_to_square,
    p_promotion, p_san, p_fen, p_white_time_ms, p_black_time_ms, p_played_at
  );

  update public.games
  set ply = p_expected_ply + 1,
      turn = p_next_turn,
      fen = p_fen,
      white_time_ms = p_white_time_ms,
      black_time_ms = p_black_time_ms,
      turn_started_at = p_played_at,
      draw_offer_by = null
  where id = p_game_id;

  return query select * from public.games where id = p_game_id;
end;
$$;

create or replace function public.finish_game(
  p_game_id uuid,
  p_result text,
  p_reason text,
  p_white_time_ms integer,
  p_black_time_ms integer,
  p_ended_at timestamptz default now()
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  game_round_id uuid;
begin
  if p_result not in ('white_win', 'draw', 'black_win', 'double_forfeit')
    or p_white_time_ms < 0 or p_black_time_ms < 0 then
    raise exception 'invalid_game_result' using errcode = 'P0001';
  end if;

  update public.games
  set status = 'complete',
      result = p_result,
      result_reason = p_reason,
      draw_offer_by = null,
      white_time_ms = p_white_time_ms,
      black_time_ms = p_black_time_ms,
      turn_started_at = null,
      ended_at = p_ended_at,
      result_recorded_at = p_ended_at
  where id = p_game_id
    and status <> 'complete'
    and black_player_id is not null
  returning round_id into game_round_id;

  if not found then
    return false;
  end if;

  if not exists (
    select 1 from public.games
    where round_id = game_round_id and status <> 'complete'
  ) then
    update public.rounds
    set status = 'complete', completed_at = p_ended_at
    where id = game_round_id;
    update public.tournament
    set status = 'complete'
    where id = true and exists (
      select 1 from public.rounds
      where id = game_round_id and round_number = 7 and status = 'complete'
    );
  end if;

  return true;
end;
$$;

create or replace function public.offer_game_draw(
  p_game_id uuid,
  p_player_id uuid
)
returns setof public.games
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.games
  set draw_offer_by = p_player_id
  where id = p_game_id
    and status = 'active'
    and black_player_id is not null
    and p_player_id in (white_player_id, black_player_id)
    and draw_offer_by is null;

  return query select * from public.games where id = p_game_id
    and draw_offer_by = p_player_id;
end;
$$;

create or replace function public.respond_game_draw(
  p_game_id uuid,
  p_player_id uuid,
  p_accept boolean
)
returns setof public.games
language plpgsql
security definer
set search_path = public
as $$
declare
  game_row public.games%rowtype;
begin
  select * into game_row
  from public.games
  where id = p_game_id
  for update;

  if not found or game_row.status <> 'active'
    or game_row.black_player_id is null
    or p_player_id not in (game_row.white_player_id, game_row.black_player_id)
    or game_row.draw_offer_by is null
    or game_row.draw_offer_by = p_player_id then
    return;
  end if;

  if p_accept then
    update public.games
    set status = 'complete',
        result = 'draw',
        result_reason = 'draw_agreement',
        draw_offer_by = null,
        white_time_ms = case when turn = 'w'
          then greatest(0, white_time_ms - floor(extract(epoch from (now() - turn_started_at)) * 1000)::integer)
          else white_time_ms end,
        black_time_ms = case when turn = 'b'
          then greatest(0, black_time_ms - floor(extract(epoch from (now() - turn_started_at)) * 1000)::integer)
          else black_time_ms end,
        turn_started_at = null,
        ended_at = now(),
        result_recorded_at = now()
    where id = p_game_id;

    if not exists (
      select 1 from public.games
      where round_id = game_row.round_id and id <> p_game_id
        and status <> 'complete'
    ) then
      update public.rounds
      set status = 'complete', completed_at = now()
      where id = game_row.round_id;
      update public.tournament
      set status = 'complete'
      where id = true and exists (
        select 1 from public.rounds
        where id = game_row.round_id and round_number = 7 and status = 'complete'
      );
    end if;
  else
    update public.games set draw_offer_by = null where id = p_game_id;
  end if;

  return query select * from public.games where id = p_game_id;
end;
$$;

create or replace function public.override_game_result(
  p_game_id uuid,
  p_result text,
  p_reason text default 'admin_override'
)
returns setof public.games
language plpgsql
security definer
set search_path = public
as $$
declare
  game_round_id uuid;
begin
  if p_result not in ('white_win', 'draw', 'black_win', 'double_forfeit') then
    raise exception 'invalid_game_result' using errcode = 'P0001';
  end if;

  update public.games
  set status = 'complete',
      result = p_result,
      result_reason = p_reason,
      draw_offer_by = null,
      turn_started_at = null,
      ended_at = coalesce(ended_at, now()),
      result_recorded_at = coalesce(result_recorded_at, now())
  where id = p_game_id and black_player_id is not null
  returning round_id into game_round_id;

  if not found then
    return;
  end if;

  if not exists (
    select 1 from public.games
    where round_id = game_round_id and status <> 'complete'
  ) then
    update public.rounds
    set status = 'complete', completed_at = coalesce(completed_at, now())
    where id = game_round_id;
    update public.tournament
    set status = 'complete'
    where id = true and exists (
      select 1 from public.rounds
      where id = game_round_id and round_number = 7 and status = 'complete'
    );
  end if;

  return query select * from public.games where id = p_game_id;
end;
$$;

create or replace function public.propose_game_schedule(
  p_game_id uuid,
  p_player_id uuid,
  p_proposed_at timestamptz
)
returns setof public.schedule_proposals
language plpgsql
security definer
set search_path = public
as $$
declare
  game_row public.games%rowtype;
  proposal_id uuid;
begin
  select * into game_row from public.games where id = p_game_id for update;
  if not found or game_row.status in ('active', 'complete')
    or p_player_id not in (game_row.white_player_id, game_row.black_player_id)
    or game_row.black_player_id is null
    or game_row.scheduled_at is not null then
    return;
  end if;

  update public.schedule_proposals
  set status = 'countered'
  where game_id = p_game_id and status = 'pending';

  insert into public.schedule_proposals (game_id, proposer_id, proposed_at)
  values (p_game_id, p_player_id, p_proposed_at)
  returning id into proposal_id;

  return query select * from public.schedule_proposals where id = proposal_id;
end;
$$;

create or replace function public.respond_game_schedule(
  p_proposal_id uuid,
  p_player_id uuid,
  p_action text,
  p_counter_at timestamptz default null
)
returns setof public.schedule_proposals
language plpgsql
security definer
set search_path = public
as $$
declare
  proposal public.schedule_proposals%rowtype;
  game_row public.games%rowtype;
  new_proposal_id uuid;
begin
  select * into proposal
  from public.schedule_proposals
  where id = p_proposal_id
  for update;
  if not found or proposal.status <> 'pending' then
    return;
  end if;

  select * into game_row
  from public.games
  where id = proposal.game_id
  for update;
  if not found or game_row.status in ('active', 'complete')
    or p_player_id not in (game_row.white_player_id, game_row.black_player_id)
    or p_player_id = proposal.proposer_id then
    return;
  end if;

  if p_action = 'accept' then
    update public.schedule_proposals set status = 'accepted' where id = p_proposal_id;
    update public.games set scheduled_at = proposal.proposed_at where id = game_row.id;
    return query select * from public.schedule_proposals where id = p_proposal_id;
  elsif p_action = 'counter' and p_counter_at is not null then
    update public.schedule_proposals set status = 'countered' where id = p_proposal_id;
    insert into public.schedule_proposals (game_id, proposer_id, proposed_at)
    values (game_row.id, p_player_id, p_counter_at)
    returning id into new_proposal_id;
    return query select * from public.schedule_proposals where id = new_proposal_id;
  else
    raise exception 'invalid_schedule_response' using errcode = 'P0001';
  end if;
end;
$$;

create or replace function public.admin_set_game_schedule(
  p_game_id uuid,
  p_proposed_at timestamptz
)
returns setof public.games
language plpgsql
security definer
set search_path = public
as $$
declare
  game_row public.games%rowtype;
begin
  select * into game_row from public.games where id = p_game_id for update;
  if not found or game_row.black_player_id is null
    or game_row.status in ('active', 'complete')
    or game_row.scheduled_at is not null then
    return;
  end if;

  update public.schedule_proposals
  set status = 'countered'
  where game_id = p_game_id and status = 'pending';

  insert into public.schedule_proposals (
    game_id, proposer_id, proposed_at, status
  )
  values (p_game_id, null, p_proposed_at, 'accepted');

  update public.games set scheduled_at = p_proposed_at where id = p_game_id;
  return query select * from public.games where id = p_game_id;
end;
$$;

create or replace function public.record_game_forfeit(
  p_game_id uuid,
  p_result text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  game_round_id uuid;
begin
  if p_result not in ('white_win', 'black_win', 'double_forfeit') then
    raise exception 'invalid_forfeit_result' using errcode = 'P0001';
  end if;

  update public.games
  set status = 'complete',
      result = p_result,
      result_reason = case
        when p_result = 'double_forfeit' then 'double_forfeit'
        when p_result = 'white_win' then 'black_forfeit'
        else 'white_forfeit'
      end,
      turn_started_at = null,
      ended_at = now(),
      result_recorded_at = now()
  where id = p_game_id
    and status in ('scheduled', 'ready')
    and scheduled_at is not null
    and now() >= scheduled_at + interval '10 minutes'
    and (
      (p_result = 'white_win' and white_ready_at is not null and black_ready_at is null)
      or (p_result = 'black_win' and black_ready_at is not null and white_ready_at is null)
      or (p_result = 'double_forfeit'
        and white_ready_at is null and black_ready_at is null)
    )
  returning round_id into game_round_id;

  if not found then
    return false;
  end if;

  if not exists (
    select 1 from public.games
    where round_id = game_round_id and status <> 'complete'
  ) then
    update public.rounds set status = 'complete', completed_at = now()
    where id = game_round_id;
    update public.tournament
    set status = 'complete'
    where id = true and exists (
      select 1 from public.rounds
      where id = game_round_id and round_number = 7 and status = 'complete'
    );
  end if;
  return true;
end;
$$;

create or replace function public.withdraw_player(p_player_id uuid)
returns setof public.players
language plpgsql
security definer
set search_path = public
as $$
declare
  current_status text;
begin
  select status into current_status
  from public.tournament
  where id = true
  for update;

  if current_status not in ('registration', 'running') then
    return;
  end if;

  update public.players
  set status = 'withdrawn'
  where id = p_player_id and status = 'approved';
  return query select * from public.players where id = p_player_id;
end;
$$;

revoke all on function public.publish_round(integer, jsonb, uuid[]) from public, anon, authenticated;
revoke all on function public.mark_game_ready(uuid, uuid) from public, anon, authenticated;
revoke all on function public.apply_game_move(uuid, uuid, integer, text, text, text, text, text, integer, integer, char, timestamptz) from public, anon, authenticated;
revoke all on function public.finish_game(uuid, text, text, integer, integer, timestamptz) from public, anon, authenticated;
revoke all on function public.offer_game_draw(uuid, uuid) from public, anon, authenticated;
revoke all on function public.respond_game_draw(uuid, uuid, boolean) from public, anon, authenticated;
revoke all on function public.override_game_result(uuid, text, text) from public, anon, authenticated;
revoke all on function public.propose_game_schedule(uuid, uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.respond_game_schedule(uuid, uuid, text, timestamptz) from public, anon, authenticated;
revoke all on function public.admin_set_game_schedule(uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.record_game_forfeit(uuid, text) from public, anon, authenticated;
revoke all on function public.withdraw_player(uuid) from public, anon, authenticated;

grant execute on function public.publish_round(integer, jsonb, uuid[]) to service_role;
grant execute on function public.mark_game_ready(uuid, uuid) to service_role;
grant execute on function public.apply_game_move(uuid, uuid, integer, text, text, text, text, text, integer, integer, char, timestamptz) to service_role;
grant execute on function public.finish_game(uuid, text, text, integer, integer, timestamptz) to service_role;
grant execute on function public.offer_game_draw(uuid, uuid) to service_role;
grant execute on function public.respond_game_draw(uuid, uuid, boolean) to service_role;
grant execute on function public.override_game_result(uuid, text, text) to service_role;
grant execute on function public.propose_game_schedule(uuid, uuid, timestamptz) to service_role;
grant execute on function public.respond_game_schedule(uuid, uuid, text, timestamptz) to service_role;
grant execute on function public.admin_set_game_schedule(uuid, timestamptz) to service_role;
grant execute on function public.record_game_forfeit(uuid, text) to service_role;
grant execute on function public.withdraw_player(uuid) to service_role;
