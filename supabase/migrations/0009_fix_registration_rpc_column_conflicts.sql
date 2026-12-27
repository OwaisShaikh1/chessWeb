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
#variable_conflict use_column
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

notify pgrst, 'reload schema';

-- Confirms this database now has the new function
select case
  when pg_get_functiondef('public.register_player_for_tournament(uuid,text,text,text)'::regprocedure)
    like '%#variable_conflict use_column%'
  then 'FIXED' else 'NOT FIXED'
end as result;
