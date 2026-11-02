-- Safe operational rollback for 008_teacher_management.sql.
-- Run after rolling back application code. Additive teacher fields, shifts, indexes and
-- their rows are intentionally retained; this file removes only the new API functions.
-- No CASCADE is used. Unknown dependents stop the transaction for review.
begin;

-- PostgreSQL cannot remove appended view columns with CREATE OR REPLACE VIEW, so restore
-- the original 003 view explicitly. DROP VIEW (without CASCADE) safely refuses unknown dependents.
drop view public.employee_directory;
create view public.employee_directory
with (security_barrier = true)
as
select
  e.id, e.full_name, e.national_id, e.employee_no, e.job_title, e.phone, e.subject,
  e.staff_type,
  case when public.my_role() = 'general_manager' then e.salary_due else null end as salary_due,
  e.active, e.notes, e.created_at, e.updated_at
from public.employees as e
where
  (public.my_role() in ('general_manager','admin_staff') and public.has_perm('staff'))
  or (public.my_role() = 'viewer' and e.staff_type = 'teacher' and public.has_perm('staff'));
grant select on public.employee_directory to authenticated;

revoke all on function public.save_teacher(uuid,text,text,text,text,text,text,date,text,text[],boolean,text) from public, anon, authenticated;
revoke all on function public.import_teachers(jsonb) from public, anon, authenticated;
revoke all on function public.set_teacher_active(uuid,boolean) from public, anon, authenticated;
revoke all on function public.remove_teacher(uuid) from public, anon, authenticated;
drop function public.save_teacher(uuid,text,text,text,text,text,text,date,text,text[],boolean,text);
drop function public.import_teachers(jsonb);
drop function public.set_teacher_active(uuid,boolean);
drop function public.remove_teacher(uuid);

commit;
