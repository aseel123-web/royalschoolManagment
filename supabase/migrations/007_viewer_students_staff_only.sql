-- Royal School: restrict viewer to read-only student and staff sections.
-- This does not read, grant, revoke, or modify role_perms. It does not change RLS,
-- table grants, policies, or data. CREATE OR REPLACE preserves the existing function ACL.
-- Apply only after migration 006; rollback SQL is provided in supabase/rollback/.
begin;

create or replace function public.has_perm(p text)
returns boolean
language sql stable security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select case public.my_role()
    when 'general_manager' then p = any (array[
      'dashboard','students','manage_students','staff','manage_staff','classes',
      'admissions','attendance','academics','fin_students','expenses','reports','users','settings'
    ])
    when 'admin_staff' then p = any (array[
      'dashboard','students','manage_students','staff','manage_staff','classes',
      'admissions','attendance','academics','fin_students','reports'
    ])
    when 'viewer' then p = any (array['students','staff'])
    else false
  end
$$;

commit;
