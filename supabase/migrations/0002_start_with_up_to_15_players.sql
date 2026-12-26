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
