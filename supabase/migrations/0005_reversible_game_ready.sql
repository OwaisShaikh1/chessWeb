create or replace function public.set_game_ready(
  p_game_id uuid,
  p_player_id uuid,
  p_ready boolean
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

  if not found or p_ready is null or p_player_id is null
    or game_row.black_player_id is null
    or p_player_id not in (game_row.white_player_id, game_row.black_player_id)
    or game_row.status not in ('scheduled', 'ready') then
    return;
  end if;

  update public.games
  set white_ready_at = case
        when p_player_id = white_player_id then
          case when p_ready then coalesce(white_ready_at, now()) else null end
        else white_ready_at
      end,
      black_ready_at = case
        when p_player_id = black_player_id then
          case when p_ready then coalesce(black_ready_at, now()) else null end
        else black_ready_at
      end,
      status = case
        when p_ready
          and (white_ready_at is not null or p_player_id = white_player_id)
          and (black_ready_at is not null or p_player_id = black_player_id)
          then 'active'
        when p_ready
          or (p_player_id = white_player_id and black_ready_at is not null)
          or (p_player_id = black_player_id and white_ready_at is not null)
          then 'ready'
        else 'scheduled'
      end,
      started_at = case
        when p_ready
          and (white_ready_at is not null or p_player_id = white_player_id)
          and (black_ready_at is not null or p_player_id = black_player_id)
          then coalesce(started_at, now())
        else null
      end,
      turn_started_at = case
        when p_ready
          and (white_ready_at is not null or p_player_id = white_player_id)
          and (black_ready_at is not null or p_player_id = black_player_id)
          then coalesce(turn_started_at, now())
        else null
      end
  where id = p_game_id;

  return query select * from public.games where id = p_game_id;
end;
$$;

revoke all on function public.set_game_ready(uuid, uuid, boolean)
  from public, anon, authenticated;
grant execute on function public.set_game_ready(uuid, uuid, boolean)
  to service_role;

notify pgrst, 'reload schema';
