-- Aggiornamento quasi immediato Parkly - Google Calendar (dopo database.sql).
create extension if not exists pg_net;
alter table public.google_sync add column if not exists avviso text;

-- il programma Google comunica qui il suo indirizzo
create or replace function public.google_sync_avviso(p_chiave text, p_url text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.google_sync_controlla(p_chiave);
  if p_url is not null and p_url !~ '^https://script\.google\.com/macros/s/[A-Za-z0-9_-]+/exec\?k=[a-f0-9]+$' then
    raise exception 'Indirizzo del programma non valido';
  end if;
  update public.google_sync set avviso = p_url where id = 1;
end $$;
revoke all on function public.google_sync_avviso(text, text) from public, authenticated;
grant execute on function public.google_sync_avviso(text, text) to anon;

-- quando una persona cambia una posa in Parkly, sveglia il programma
create or replace function public.pose_avvisa() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_url text;
begin
  if auth.uid() is null then return null; end if;
  begin
    select avviso into v_url from public.google_sync where id = 1;
    if v_url is not null then
      perform net.http_post(url := v_url, body := '{}'::jsonb, timeout_milliseconds := 20000);
    end if;
  exception when others then null; -- resta il controllo ogni 5 minuti
  end;
  return null;
end $$;
revoke all on function public.pose_avvisa() from public, anon, authenticated;
create or replace trigger pose_avvisa after insert or update or delete on public.pose
  for each row execute function public.pose_avvisa();
notify pgrst, 'reload schema';
