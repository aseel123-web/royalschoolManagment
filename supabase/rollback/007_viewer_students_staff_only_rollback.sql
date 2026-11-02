-- Rollback for 007_viewer_students_staff_only.sql.
-- Restores the migration 006 allow-list; this changes no rows or table privileges.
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
    when 'viewer' then p = any (array['dashboard','students','staff','classes'])
    else false
  end
$$;

commit;
