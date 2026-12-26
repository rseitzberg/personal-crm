-- Personal CRM changes to Atomic CRM's database: privacy, sign-in and access.

-- 1. No look-ups at outside services. Atomic CRM sent a hash of every contact's
--    email to Gravatar, and their email domain and company website to
--    favicon.show, each time a record was saved.
drop trigger if exists "20_contact_saved" on public.contacts;
drop trigger if exists company_saved on public.companies;
drop function if exists public.handle_contact_saved();
drop function if exists public.handle_company_saved();
drop function if exists public.get_avatar_for_email(text);
drop function if exists public.get_domain_favicon(text);
drop extension if exists http;

-- 2. Nobody can sign up on their own, not even the first person. Every account
--    needs a row in user_invitations first (scripts/create-owner.mjs adds the
--    owner's). The first account is still the administrator.
create or replace function public.handle_new_user() returns trigger
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  sales_count int;
begin
  delete from public.user_invitations where user_id = new.id;
  if not found then
    raise exception 'Sign up is not allowed';
  end if;

  select count(id) into sales_count from public.sales;

  insert into public.sales (first_name, last_name, email, user_id, administrator)
  values (
    coalesce(new.raw_user_meta_data ->> 'first_name', 'Pending'),
    coalesce(new.raw_user_meta_data ->> 'last_name', 'Pending'),
    new.email,
    new.id,
    sales_count = 0
  );
  return new;
end;
$$;

-- Signing in updates auth.users, which runs this. Atomic CRM then set the name
-- of an account without one in its sign-in data to "Pending"; keep it instead.
create or replace function public.handle_update_user() returns trigger
    language plpgsql security definer
    set search_path to ''
    as $$
begin
  update public.sales
  set
    first_name = coalesce(new.raw_user_meta_data ->> 'first_name', new.raw_user_meta_data -> 'custom_claims' ->> 'first_name', first_name),
    last_name = coalesce(new.raw_user_meta_data ->> 'last_name', new.raw_user_meta_data -> 'custom_claims' ->> 'last_name', last_name),
    email = new.email
  where user_id = new.id;

  return new;
end;
$$;

-- 3. Reading needs an active account too. Atomic CRM let any signed-in session
--    read everything, including an account that was switched off.
--    SECURITY DEFINER so the policy on sales can use it without calling itself.
create or replace function public.is_active_sale() returns boolean
    language sql stable security definer
    set search_path to ''
    as $$
  select exists (
    select 1 from public.sales where user_id = (select auth.uid()) and disabled = false
  );
$$;
revoke execute on function public.is_active_sale() from public, anon;
grant execute on function public.is_active_sale() to authenticated, service_role;

alter policy "Enable read access for authenticated users" on public.companies using ((select public.is_active_sale()));
alter policy "Enable read access for authenticated users" on public.contacts using ((select public.is_active_sale()));
alter policy "Enable read access for authenticated users" on public.contact_notes using ((select public.is_active_sale()));
alter policy "Enable read access for authenticated users" on public.deals using ((select public.is_active_sale()));
alter policy "Enable read access for authenticated users" on public.deal_notes using ((select public.is_active_sale()));
alter policy "Enable read access for authenticated users" on public.tags using ((select public.is_active_sale()));
alter policy "Enable read access for authenticated users" on public.tasks using ((select public.is_active_sale()));
alter policy "Enable read access for authenticated users" on public.favicons_excluded_domains using ((select public.is_active_sale()));
alter policy "Enable read access for authenticated users" on public.sales using ((select public.is_active_sale()));
alter policy "Enable read for authenticated" on public.configuration using ((select public.is_active_sale()));
alter policy "Attachments 1mt4rzk_0" on storage.objects using (bucket_id = 'attachments' and (select public.is_active_sale()));

-- 4. Atomic CRM's assistant server is not part of this app, so its login goes.
do $$
begin
  if exists (select from pg_roles where rolname = 'mcp_authenticator') then
    revoke authenticated from mcp_authenticator;
    drop role mcp_authenticator;
  end if;
end $$;

-- 5. Deleting a company must not delete the people who work there.
alter table public.contacts drop constraint contacts_company_id_fkey;
alter table public.contacts
    add constraint contacts_company_id_fkey foreign key (company_id)
    references public.companies(id) on update cascade on delete set null;

-- 6. Merging keeps a record of which contact became which, so links to the
--    old one still work.
create table public.contact_merges (
    old_id bigint primary key,
    new_id bigint not null,
    merged_at timestamp with time zone not null default now()
);
alter table public.contact_merges enable row level security;
revoke all on table public.contact_merges from anon, authenticated;
grant select, insert on table public.contact_merges to authenticated;
grant all on table public.contact_merges to service_role;
create policy "Read for active users" on public.contact_merges for select to authenticated using ((select public.is_active_sale()));
create policy "Insert for active users" on public.contact_merges for insert to authenticated with check ((select public.is_active_sale()));

-- The id a contact has now, following any number of merges.
create or replace function public.resolve_contact_id(contact_id bigint) returns bigint
    language sql stable
    set search_path to ''
    as $$
  with recursive chain(id, depth) as (
    select contact_id, 0
    union all
    select m.new_id, chain.depth + 1
    from chain join public.contact_merges m on m.old_id = chain.id
    where chain.depth < 100
  )
  select id from chain order by depth desc limit 1;
$$;
revoke all on function public.resolve_contact_id(bigint) from public, anon;
grant execute on function public.resolve_contact_id(bigint) to authenticated, service_role;
