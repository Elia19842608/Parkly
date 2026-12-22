-- Collegamento Parkly - Google Calendar. Si esegue una volta sola.
alter table public.pose
  add column if not exists origine text not null default 'parkly',
  add column if not exists google_id text unique,
  add column if not exists google_squadra text,
  add column if not exists google_base jsonb,
  add column if not exists dettagli text,
  add column if not exists aggiornato_il timestamptz not null default now();

create table if not exists public.pose_cancellate (
  google_id text primary key,
  cancellata_il timestamptz not null default now()
);
alter table public.pose_cancellate enable row level security;
revoke all on public.pose_cancellate from anon, authenticated;

create table if not exists public.google_sync (
  id int primary key default 1 check (id = 1),
  chiave text not null,
  ultimo timestamptz,
  esito text
);
alter table public.google_sync enable row level security;
revoke all on public.google_sync from anon, authenticated;
grant select (id, ultimo, esito) on public.google_sync to authenticated;
create policy "admin vede stato google" on public.google_sync for select to authenticated
  using (exists (select 1 from public.profili where id = auth.uid() and ruolo = 'admin'));

create or replace function public.pose_modificata() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (new.titolo, new.inizio, new.giorni, new.squadra, new.note)
     is distinct from (old.titolo, old.inizio, old.giorni, old.squadra, old.note) then
    new.aggiornato_il := now();
  end if;
  return new;
end $$;
create or replace trigger pose_modificata before update on public.pose
  for each row execute function public.pose_modificata();

create or replace function public.pose_cancellata() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.google_id is not null and old.origine = 'parkly' then
    insert into public.pose_cancellate (google_id) values (old.google_id) on conflict do nothing;
  end if;
  return old;
end $$;
create or replace trigger pose_cancellata after delete on public.pose
  for each row execute function public.pose_cancellata();

create or replace function public.google_sync_controlla(p_chiave text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.google_sync
                 where chiave = encode(sha256(convert_to(coalesce(p_chiave, ''), 'UTF8')), 'hex')) then
    raise exception 'Password del collegamento non valida';
  end if;
end $$;

create or replace function public.google_sync_leggi(p_chiave text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform public.google_sync_controlla(p_chiave);
  return jsonb_build_object(
    'pose', coalesce((select jsonb_agg(to_jsonb(p)) from public.pose p
                      where p.inizio > current_date - 150), '[]'::jsonb),
    'persone', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'nome', nome) order by nome)
                         from public.profili
                         where ruolo = 'posatore' or (ruolo = 'ispettore' and anche_posatore)), '[]'::jsonb),
    'cancellate', coalesce((select jsonb_agg(google_id) from public.pose_cancellate), '[]'::jsonb));
end $$;

create or replace function public.google_sync_scrivi(p_chiave text, p_dati jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r jsonb; v public.pose; v_vecchia public.pose; v_squadra uuid[]; v_nomi text[];
  n_nuove int := 0; n_mod int := 0; n_tolte int := 0;
begin
  perform public.google_sync_controlla(p_chiave);

  for r in select * from jsonb_array_elements(coalesce(p_dati->'nuovi', '[]'::jsonb)) loop
    select coalesce(array_agg(f.id order by x.n), '{}'), coalesce(array_agg(f.nome order by x.n), '{}')
      into v_squadra, v_nomi
      from jsonb_array_elements_text(r->'squadra') with ordinality x(id, n)
      join public.profili f on f.id = x.id::uuid;
    insert into public.pose (titolo, inizio, giorni, squadra, squadra_nomi, note, origine, google_id, google_squadra, google_base)
    values (r->>'titolo', (r->>'inizio')::date, (r->>'giorni')::int, v_squadra, v_nomi, r->>'note',
            'google', r->>'google_id', r->>'google_squadra', r->'google_base')
    on conflict (google_id) do nothing;
    if found then n_nuove := n_nuove + 1; end if;
  end loop;

  for r in select * from jsonb_array_elements(coalesce(p_dati->'modifiche', '[]'::jsonb)) loop
    -- se intanto qualcuno l'ha cambiata in Parkly si riprova al giro dopo
    select * into v_vecchia from public.pose
      where id = (r->>'id')::uuid and aggiornato_il = (r->>'visto')::timestamptz for update;
    continue when not found;
    select coalesce(array_agg(f.id order by x.n), '{}'), coalesce(array_agg(f.nome order by x.n), '{}')
      into v_squadra, v_nomi
      from jsonb_array_elements_text(r->'squadra') with ordinality x(id, n)
      join public.profili f on f.id = x.id::uuid;
    update public.pose set titolo = r->>'titolo', inizio = (r->>'inizio')::date, giorni = (r->>'giorni')::int,
      squadra = v_squadra, squadra_nomi = v_nomi, note = r->>'note', google_id = r->>'google_id',
      google_squadra = r->>'google_squadra', google_base = r->'google_base'
      where id = v_vecchia.id returning * into v;
    n_mod := n_mod + 1;
    if v.preventivo_id is not null and (v.inizio, v.squadra) is distinct from (v_vecchia.inizio, v_vecchia.squadra) then
      update public.preventivi set
        data_lavori = (select min(inizio) from public.pose where preventivo_id = v.preventivo_id),
        posatore_id = coalesce(v.squadra[1], posatore_id)
        where id = v.preventivo_id;
      insert into public.ispettori_comuni (ispettore_id, comune_id)
        select f.id, p.comune_id from public.preventivi p
        join public.profili f on f.id = v.squadra[1] and f.ruolo = 'ispettore'
        where p.id = v.preventivo_id and not exists (
          select 1 from public.ispettori_comuni i where i.ispettore_id = f.id and i.comune_id = p.comune_id);
    end if;
  end loop;

  for r in select * from jsonb_array_elements(coalesce(p_dati->'eliminate', '[]'::jsonb)) loop
    delete from public.pose where id = (r#>>'{}')::uuid returning * into v;
    continue when not found;
    n_tolte := n_tolte + 1;
    delete from public.pose_cancellate where google_id = v.google_id;
    if v.preventivo_id is not null then
      update public.preventivi set data_lavori =
        (select min(inizio) from public.pose where preventivo_id = v.preventivo_id)
        where id = v.preventivo_id;
    end if;
  end loop;

  delete from public.pose_cancellate where google_id in
    (select jsonb_array_elements_text(coalesce(p_dati->'cancellate', '[]'::jsonb)));
  update public.google_sync set ultimo = now(), esito = coalesce(p_dati->>'esito', 'ok') where id = 1;
  return jsonb_build_object('nuove', n_nuove, 'modificate', n_mod, 'tolte', n_tolte);
end $$;

revoke all on function public.google_sync_controlla(text), public.pose_cancellata(), public.pose_modificata() from public, anon, authenticated;
revoke all on function public.google_sync_leggi(text), public.google_sync_scrivi(text, jsonb) from public, authenticated;
grant execute on function public.google_sync_leggi(text), public.google_sync_scrivi(text, jsonb) to anon;
notify pgrst, 'reload schema';

-- Crea la password del collegamento: compare qui sotto una volta sola.
with nuova as (select replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '') as password),
salva as (
  insert into public.google_sync (id, chiave)
  select 1, encode(sha256(convert_to(password, 'UTF8')), 'hex') from nuova
  on conflict (id) do update set chiave = excluded.chiave returning id)
select password as "PASSWORD DA COPIARE" from nuova, salva;
