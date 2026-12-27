-- Segnalazioni dei comuni su un gioco. Si incolla una volta sola in Supabase > SQL Editor.
create table if not exists public.segnalazioni (
  id uuid primary key default gen_random_uuid(),
  gioco_id uuid not null references public.giochi(id) on delete cascade,
  comune_id uuid not null references public.comuni(id) on delete cascade,
  testo text not null check (length(btrim(testo)) between 1 and 2000),
  foto text[] not null default '{}',
  autore uuid references public.profili(id) on delete set null,
  autore_nome text,
  autore_email text,
  creata_il timestamptz not null default now(),
  mail_il timestamptz
);
create index if not exists segnalazioni_gioco on public.segnalazioni (gioco_id);
create index if not exists segnalazioni_comune on public.segnalazioni (comune_id);
alter table public.segnalazioni enable row level security;
revoke all on public.segnalazioni from anon, authenticated;
grant select, delete on public.segnalazioni to authenticated;
grant insert (gioco_id, testo, foto) on public.segnalazioni to authenticated;

-- comune, autore e data li scrive il database, non chi invia
create or replace function public.segnalazione_completa() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  select p.comune_id into new.comune_id from public.giochi g join public.parchi p on p.id = g.parco_id
    where g.id = new.gioco_id and g.rimosso_il is null;
  if new.comune_id is null then raise exception 'Attrezzatura non trovata'; end if;
  new.autore := auth.uid();
  select nome, email into new.autore_nome, new.autore_email from public.profili where id = new.autore;
  new.creata_il := now();
  new.mail_il := null;
  if cardinality(new.foto) > 6 then raise exception 'Al massimo 6 foto'; end if;
  if exists (select 1 from unnest(new.foto) f where f is null or f !~
    '^https://mobefattfjxtmqgflzts\.supabase\.co/storage/v1/object/public/parkly-foto/segnalazioni/[a-z0-9-]+_f\.jpg$') then
    raise exception 'Foto non valida';
  end if;
  if (select count(*) from public.segnalazioni where autore = new.autore and creata_il > now() - interval '1 hour') >= 20 then
    raise exception 'Troppe segnalazioni in un''ora: riprova più tardi';
  end if;
  return new;
end $$;
revoke all on function public.segnalazione_completa() from public, anon, authenticated;
create or replace trigger segnalazione_completa before insert on public.segnalazioni
  for each row execute function public.segnalazione_completa();

drop policy if exists segn_select on public.segnalazioni;
create policy segn_select on public.segnalazioni for select to authenticated using (
  public.is_admin() or public.ispettore_su_comune(comune_id)
  or (public.ruolo_utente() = 'comune' and comune_id = public.comune_utente()));
drop policy if exists segn_insert on public.segnalazioni;
create policy segn_insert on public.segnalazioni for insert to authenticated with check (
  public.ruolo_utente() = 'comune' and comune_id = public.comune_utente());
drop policy if exists segn_delete on public.segnalazioni;
create policy segn_delete on public.segnalazioni for delete to authenticated using (public.is_admin());

-- chiave dello script Google che spedisce le mail: qui resta solo la sua impronta
create table if not exists public.segnalazioni_mail (
  id int primary key default 1 check (id = 1),
  impronta text not null
);
alter table public.segnalazioni_mail enable row level security;
revoke all on public.segnalazioni_mail from anon, authenticated;

create or replace function public.segnalazioni_controlla(p_chiave text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.segnalazioni_mail
    where impronta = encode(sha256(convert_to(coalesce(p_chiave, ''), 'UTF8')), 'hex')) then
    raise exception 'Chiave non valida';
  end if;
end $$;
revoke all on function public.segnalazioni_controlla(text) from public, anon, authenticated;

create or replace function public.segnalazioni_da_inviare(p_chiave text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform public.segnalazioni_controlla(p_chiave);
  return jsonb_build_object(
    'a', (select nullif(btrim(email), '') from public.azienda where id = 1),
    'righe', (select coalesce(jsonb_agg(to_jsonb(x) order by x.creata_il), '[]'::jsonb) from (
      select s.id, s.testo, s.foto, s.creata_il, s.autore_nome, s.autore_email, s.gioco_id,
        g.nome as gioco, g.codice, p.nome as parco, p.indirizzo, c.nome as comune
      from public.segnalazioni s join public.giochi g on g.id = s.gioco_id
        join public.parchi p on p.id = g.parco_id join public.comuni c on c.id = s.comune_id
      where s.mail_il is null order by s.creata_il limit 10) x));
end $$;
revoke all on function public.segnalazioni_da_inviare(text) from public, authenticated;
grant execute on function public.segnalazioni_da_inviare(text) to anon;

create or replace function public.segnalazione_inviata(p_chiave text, p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.segnalazioni_controlla(p_chiave);
  update public.segnalazioni set mail_il = now() where id = p_id and mail_il is null;
end $$;
revoke all on function public.segnalazione_inviata(text, uuid) from public, authenticated;
grant execute on function public.segnalazione_inviata(text, uuid) to anon;
notify pgrst, 'reload schema';

-- crea la chiave e la mostra una volta: va copiata nello script Google (Proprietà script > CHIAVE)
with k as (select replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '') as chiave),
s as (insert into public.segnalazioni_mail (id, impronta)
  select 1, encode(sha256(convert_to(chiave, 'UTF8')), 'hex') from k
  on conflict (id) do update set impronta = excluded.impronta returning id)
select chiave as "CHIAVE da copiare nello script Google" from k, s;
