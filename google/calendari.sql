-- Due calendari veri, scelti in base al capo squadra (dopo database.sql e avvisi.sql).
alter table public.profili add column if not exists calendario text
  check (calendario in ('nuova_era', 'altri'));
alter table public.pose add column if not exists google_calendario text;

create or replace function public.google_sync_leggi(p_chiave text, p_versione int) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform public.google_sync_controlla(p_chiave);
  if p_versione is distinct from 2 then raise exception 'Programma Google da aggiornare'; end if;
  return jsonb_build_object(
    'pose', coalesce((select jsonb_agg(to_jsonb(p)) from public.pose p
                      where p.inizio > current_date - 150), '[]'::jsonb),
    'persone', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'nome', nome, 'calendario', calendario) order by nome)
                         from public.profili
                         where ruolo = 'posatore' or (ruolo = 'ispettore' and anche_posatore)), '[]'::jsonb),
    'cancellate', coalesce((select jsonb_agg(google_id) from public.pose_cancellate), '[]'::jsonb));
end $$;

-- il programma vecchio, che conosce solo "prova", da qui in poi viene rifiutato
create or replace function public.google_sync_leggi(p_chiave text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  raise exception 'Programma Google da aggiornare';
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
    insert into public.pose (titolo, inizio, giorni, squadra, squadra_nomi, note, origine, google_id, google_squadra, google_base, google_calendario)
    values (r->>'titolo', (r->>'inizio')::date, (r->>'giorni')::int, v_squadra, v_nomi, r->>'note',
            'google', r->>'google_id', r->>'google_squadra', r->'google_base', r->>'google_calendario')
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
      google_squadra = r->>'google_squadra', google_base = r->'google_base',
      google_calendario = r->>'google_calendario'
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

revoke all on function public.google_sync_leggi(text, int) from public, authenticated;
grant execute on function public.google_sync_leggi(text, int) to anon;
notify pgrst, 'reload schema';
