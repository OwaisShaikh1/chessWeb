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

  if approved_count < 9 then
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

notify pgrst, 'reload schema';
