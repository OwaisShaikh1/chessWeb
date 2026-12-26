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

revoke all on function public.mark_game_ready(uuid, uuid) from public, anon, authenticated;
grant execute on function public.mark_game_ready(uuid, uuid) to service_role;
