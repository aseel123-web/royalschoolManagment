-- Royal School current-term settings (additive only).
-- Apply after 001_schema.sql, 002_school_core.sql, and 003_three_roles_security.sql.
-- Existing admissions rows are preserved; their new term value remains NULL.
begin;

create table if not exists public.school_term_settings (
  school_year text primary key,
  current_term text not null default 'الفصل الأول'
    check (current_term in ('الفصل الأول', 'الفصل الثاني')),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

-- Add a nullable field only. No existing admission row is backfilled or rewritten.
alter table public.admission_applications
  add column if not exists term text;

alter table public.school_term_settings enable row level security;
revoke all on table public.school_term_settings from public, anon, authenticated;
grant select, insert, update on table public.school_term_settings to authenticated;

-- Readers that enter grades or admissions can load the selected default; only users
-- with the settings permission can create or change the persisted choice.
do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_policies
    where schemaname = 'public'
      and tablename = 'school_term_settings'
      and policyname = 'school_term_settings_read'
  ) then
    execute $policy$
      create policy school_term_settings_read
      on public.school_term_settings for select to authenticated
      using (
        public.has_perm('settings')
        or public.has_perm('academics')
        or public.has_perm('admissions')
      )
    $policy$;
  end if;

  if not exists (
    select 1 from pg_catalog.pg_policies
    where schemaname = 'public'
      and tablename = 'school_term_settings'
      and policyname = 'school_term_settings_insert'
  ) then
    execute $policy$
      create policy school_term_settings_insert
      on public.school_term_settings for insert to authenticated
      with check (public.has_perm('settings'))
    $policy$;
  end if;

  if not exists (
    select 1 from pg_catalog.pg_policies
    where schemaname = 'public'
      and tablename = 'school_term_settings'
      and policyname = 'school_term_settings_update'
  ) then
    execute $policy$
      create policy school_term_settings_update
      on public.school_term_settings for update to authenticated
      using (public.has_perm('settings'))
      with check (public.has_perm('settings'))
    $policy$;
  end if;
end
$$;

commit;
