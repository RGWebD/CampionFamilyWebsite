-- Family website: every row belongs to one member. Private unless the owner shares it.
create extension if not exists pgcrypto with schema extensions;
create schema if not exists private;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null,
  look text not null default 'plain' check (look in ('letters', 'plain')),
  writes_letters boolean not null default false,
  gets_letters boolean not null default false,
  sort int not null default 0,
  must_change boolean not null default true
);

-- Only people with a profile are members. A stray sign-up has none, so it sees nothing.
create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = auth.uid());
$$;

create table public.sections (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 80),
  blurb text not null default '' check (char_length(blurb) <= 300),
  kind text not null default 'photos' check (kind in ('photos', 'trips', 'journal', 'books')),
  grp text not null default '',
  sort int not null default 100,
  created_at timestamptz not null default now()
);
create index on public.sections(owner);

create table public.entries (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  section_id uuid not null references public.sections(id) on delete restrict,
  title text not null default '',
  body text not null default '',
  happened_on date,
  ended_on date,
  place text not null default '',
  hotels text not null default '',
  itinerary text not null default '',
  author text not null default '',
  shared_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.entries(owner, section_id);
create index on public.entries(shared_at) where shared_at is not null;

create table public.letters (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  recipient uuid not null references public.profiles(id) on delete restrict,
  title text not null default '',
  open_when text not null default '',
  body text not null default '',
  given_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (recipient <> owner)
);
create index on public.letters(owner);
create index on public.letters(recipient) where given_at is not null;

create table public.media (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  entry_id uuid references public.entries(id) on delete cascade,
  letter_id uuid references public.letters(id) on delete cascade,
  kind text not null check (kind in ('photo', 'video', 'audio')),
  path text not null unique,
  thumb text,
  name text not null default '',
  caption text not null default '',
  width int, height int, seconds numeric,
  bytes bigint not null default 0,
  created_at timestamptz not null default now(),
  check (num_nonnulls(entry_id, letter_id) = 1),
  -- files must sit in the owner's own folder, or sharing a row could expose someone else's file
  check (path like owner::text || '/%'),
  check (thumb is null or thumb like owner::text || '/%')
);
create index on public.media(entry_id);
create index on public.media(letter_id);

create or replace function private.touch() returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;
create trigger entries_touch before update on public.entries for each row execute function private.touch();
create trigger letters_touch before update on public.letters for each row execute function private.touch();

-- visibility helpers: security definer so that policies don't recurse into each other
create or replace function public.can_see_entry(eid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.entries e where e.id = eid
    and (e.owner = auth.uid() or (e.shared_at is not null and e.deleted_at is null and public.is_member())));
$$;
create or replace function public.can_see_letter(lid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.letters l where l.id = lid
    and (l.owner = auth.uid() or (l.recipient = auth.uid() and l.given_at is not null and l.deleted_at is null)));
$$;
create or replace function public.can_see_file(fname text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.media m where (m.path = fname or m.thumb = fname)
    and (m.owner = auth.uid() or public.can_see_entry(m.entry_id) or public.can_see_letter(m.letter_id)));
$$;
create or replace function public.owns_section(sid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.sections where id = sid and owner = auth.uid());
$$;
create or replace function public.owns_parent(eid uuid, lid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.entries where id = eid and owner = auth.uid())
      or exists (select 1 from public.letters where id = lid and owner = auth.uid());
$$;

alter table public.profiles enable row level security;
alter table public.sections enable row level security;
alter table public.entries enable row level security;
alter table public.letters enable row level security;
alter table public.media enable row level security;

create policy profiles_read on public.profiles for select to authenticated using (public.is_member());
create policy profiles_own on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

create policy sections_own on public.sections for all to authenticated
  using (owner = auth.uid()) with check (owner = auth.uid() and public.is_member());

create policy entries_read on public.entries for select to authenticated
  using (owner = auth.uid() or (shared_at is not null and deleted_at is null and public.is_member()));
create policy entries_add on public.entries for insert to authenticated
  with check (owner = auth.uid() and public.owns_section(section_id));
create policy entries_edit on public.entries for update to authenticated
  using (owner = auth.uid()) with check (owner = auth.uid() and public.owns_section(section_id));

create policy letters_read on public.letters for select to authenticated
  using (owner = auth.uid() or (recipient = auth.uid() and given_at is not null and deleted_at is null));
create policy letters_add on public.letters for insert to authenticated
  with check (owner = auth.uid() and public.is_member());
create policy letters_edit on public.letters for update to authenticated
  using (owner = auth.uid()) with check (owner = auth.uid());

create policy media_read on public.media for select to authenticated
  using (owner = auth.uid() or public.can_see_entry(entry_id) or public.can_see_letter(letter_id));
create policy media_add on public.media for insert to authenticated
  with check (owner = auth.uid() and public.owns_parent(entry_id, letter_id));
create policy media_edit on public.media for update to authenticated
  using (owner = auth.uid()) with check (owner = auth.uid() and public.owns_parent(entry_id, letter_id));
create policy media_remove on public.media for delete to authenticated using (owner = auth.uid());

-- Entries and letters are never hard-deleted from the site: "delete" sets deleted_at, so they can be restored.
revoke all on public.profiles, public.sections, public.entries, public.letters, public.media from anon, authenticated;
grant usage on schema public to authenticated;
grant select on public.profiles to authenticated;
grant update (must_change) on public.profiles to authenticated;
grant select, insert, update, delete on public.sections to authenticated;
grant select, insert, update on public.entries, public.letters to authenticated;
grant select, insert, delete on public.media to authenticated;
grant update (caption) on public.media to authenticated;
revoke execute on function public.is_member(), public.can_see_entry(uuid), public.can_see_letter(uuid), public.can_see_file(text), public.owns_section(uuid), public.owns_parent(uuid, uuid) from public, anon;
grant execute on function public.is_member(), public.can_see_entry(uuid), public.can_see_letter(uuid), public.can_see_file(text), public.owns_section(uuid), public.owns_parent(uuid, uuid) to authenticated;

-- one private bucket; files are only reachable through short-lived signed links
insert into storage.buckets (id, name, public, file_size_limit) values ('family', 'family', false, 52428800)
on conflict (id) do nothing;
create policy family_read on storage.objects for select to authenticated
  using (bucket_id = 'family' and ((storage.foldername(name))[1] = auth.uid()::text or public.can_see_file(name)));
create policy family_add on storage.objects for insert to authenticated
  with check (bucket_id = 'family' and (storage.foldername(name))[1] = auth.uid()::text and public.is_member());
create policy family_remove on storage.objects for delete to authenticated
  using (bucket_id = 'family' and (storage.foldername(name))[1] = auth.uid()::text);

-- Run from the SQL editor only: creates a member, or resets their password if the login exists.
-- The login name is typed on the welcome page; <login>@family.test is only an internal label, no mail is ever sent.
create or replace function private.add_member(p_login text, p_password text, p_name text, p_look text, p_writes boolean, p_gets boolean, p_sort int)
returns uuid language plpgsql security definer set search_path = '' as $$
declare uid uuid; em text := lower(trim(p_login)) || '@family.test';
begin
  select id into uid from auth.users where email = em;
  if uid is null then
    uid := gen_random_uuid();
    insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
    values ('00000000-0000-0000-0000-000000000000', uid, 'authenticated', 'authenticated', em, extensions.crypt(p_password, extensions.gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', '');
    insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
    values (gen_random_uuid(), uid, uid::text, json_build_object('sub', uid::text, 'email', em, 'email_verified', true), 'email', now(), now(), now());
  else
    update auth.users set encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf')) where id = uid;
  end if;
  insert into public.profiles (id, name, look, writes_letters, gets_letters, sort)
  values (uid, p_name, p_look, p_writes, p_gets, p_sort)
  on conflict (id) do update set must_change = true;
  return uid;
end $$;
revoke all on function private.add_member(text, text, text, text, boolean, boolean, int) from public, anon, authenticated;
