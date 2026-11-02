-- Royal School role hardening (additive and repeatable).
-- Apply after 001_schema.sql and 002_school_core.sql on a reviewed Supabase project.
-- This migration preserves application rows and tables; it changes authorization metadata,
-- policies, function grants and adds one staff classification column/view.
begin;

-- Canonical roles. Existing accounts are mapped conservatively; inactive accounts stay inactive.
do $$
declare c record;
begin
  for c in
    select conname
    from pg_constraint
    where conrelid = 'public.profiles'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%role%'
  loop
    execute format('alter table public.profiles drop constraint %I', c.conname);
  end loop;
end $$;

update public.profiles
set role = case
  when role in ('المدير العام', 'general_manager') then 'general_manager'
  when role in ('مدير المدرسة', 'موظف مالي', 'admin_staff') then 'admin_staff'
  when role in ('موظف تسجيل', 'viewer') then 'viewer'
  else 'viewer'
end;

alter table public.profiles alter column role set default 'viewer';
alter table public.profiles
  add constraint profiles_role_canonical_check
  check (role in ('general_manager', 'admin_staff', 'viewer'));

-- Keep the old permission table's rows for history/compatibility, but it is no longer
-- an authorization source and clients cannot read or change it.
insert into public.role_perms(role, perm) values
  ('general_manager','dashboard'),('general_manager','students'),('general_manager','staff'),
  ('general_manager','classes'),('general_manager','admissions'),('general_manager','attendance'),
  ('general_manager','academics'),('general_manager','fin_students'),('general_manager','expenses'),
  ('general_manager','reports'),('general_manager','users'),('general_manager','settings'),
  ('admin_staff','dashboard'),('admin_staff','students'),('admin_staff','staff'),
  ('admin_staff','classes'),('admin_staff','admissions'),('admin_staff','attendance'),
  ('admin_staff','academics'),('admin_staff','fin_students'),('admin_staff','reports'),
  ('viewer','students'),('viewer','staff')
on conflict (role,perm) do nothing;

create or replace function public.my_role()
returns text
language sql stable security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select p.role
  from public.profiles as p
  where p.id = auth.uid() and p.active = true
  limit 1
$$;

-- Fixed allow-list, deliberately independent of role_perms rows writable by an application.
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

create or replace function public.can_manage_school()
returns boolean
language sql stable security definer
set search_path = pg_catalog, public, pg_temp
as $$ select public.my_role() in ('general_manager','admin_staff') $$;

-- A secure default for future accounts: no metadata field can assign a privileged role.
create or replace function public.on_new_user()
returns trigger
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  insert into public.profiles(id, full_name, role, active)
  values (new.id, coalesce(new.raw_user_meta_data->>'full_name', new.email), 'viewer', false)
  on conflict (id) do nothing;
  return new;
end
$$;

-- Explicitly label teacher records; only explicitly classified teachers are exposed to viewers.
alter table public.employees
  add column if not exists staff_type text not null default 'employee';
update public.employees
set staff_type = 'teacher'
where staff_type = 'employee'
  and (
    nullif(trim(coalesce(subject,'')), '') is not null
    or coalesce(job_title,'') ~* '(معلم|معلمة|مدرس|مدرسة|أستاذ|استاذ|teacher|instructor|educator)'
  );
do $$
declare c record;
begin
  for c in
    select conname
    from pg_constraint
    where conrelid = 'public.employees'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%staff_type%'
  loop
    execute format('alter table public.employees drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.employees
  add constraint employees_staff_type_check check (staff_type in ('teacher','employee'));

-- Serialize profile role changes and prevent loss of the last active general manager.
create or replace function public.guard_last_general_manager()
returns trigger
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if old.role = 'general_manager' and old.active = true
     and (new.role <> 'general_manager' or new.active = false) then
    perform pg_advisory_xact_lock(731906214);
    if not exists (
      select 1 from public.profiles p
      where p.id <> old.id and p.role = 'general_manager' and p.active = true
    ) then
      raise exception 'لا يمكن تعطيل أو خفض صلاحية آخر مدير عام مفعّل';
    end if;
  end if;
  return new;
end
$$;
drop trigger if exists profiles_guard_last_general_manager on public.profiles;
create trigger profiles_guard_last_general_manager
before update of role, active on public.profiles
for each row execute function public.guard_last_general_manager();

-- This security-barrier view is the only employee-directory read surface.
-- Views are owner-executed on supported Supabase PostgreSQL versions, so every row/column
-- rule is repeated here explicitly. Salary is NULL except for the general manager.
create or replace view public.employee_directory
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

-- Salary values may only be introduced/changed by the general manager.
create or replace function public.guard_employee_salary()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    if new.salary_due is distinct from 0::numeric
       and public.my_role() is distinct from 'general_manager' then
      raise exception 'غير مصرح بتحديد الراتب';
    end if;
  elsif new.salary_due is distinct from old.salary_due
        and public.my_role() is distinct from 'general_manager' then
    raise exception 'غير مصرح بتعديل الراتب';
  end if;
  return new;
end
$$;
drop trigger if exists employees_guard_salary on public.employees;
create trigger employees_guard_salary
before insert or update on public.employees
for each row execute function public.guard_employee_salary();

-- Remove all older policies on the known application tables before installing a single
-- least-privilege policy set. This removes permissive OR-policy conflicts without touching data.
do $$
declare t text; p record;
begin
  foreach t in array array[
    'profiles','role_perms','fin_years','fin_students','expenses','audit_log',
    'school_classes','students','employees','admission_applications','school_subjects',
    'attendance_records','behavior_records','student_grades','class_timetable',
    'student_promotions','student_fin_payments','expense_payments'
  ] loop
    if to_regclass('public.'||t) is not null then
      for p in select policyname from pg_policies where schemaname='public' and tablename=t loop
        execute format('drop policy %I on public.%I', p.policyname, t);
      end loop;
    end if;
  end loop;
end $$;

alter table public.profiles enable row level security;
alter table public.role_perms enable row level security;
alter table public.fin_years enable row level security;
alter table public.fin_students enable row level security;
alter table public.expenses enable row level security;
alter table public.audit_log enable row level security;
alter table public.school_classes enable row level security;
alter table public.students enable row level security;
alter table public.employees enable row level security;
alter table public.admission_applications enable row level security;
alter table public.school_subjects enable row level security;
alter table public.attendance_records enable row level security;
alter table public.behavior_records enable row level security;
alter table public.student_grades enable row level security;
alter table public.class_timetable enable row level security;
alter table public.student_promotions enable row level security;
alter table public.student_fin_payments enable row level security;
alter table public.expense_payments enable row level security;

create policy profiles_select_own_or_manager on public.profiles
  for select to authenticated
  using (id = auth.uid() or public.my_role() = 'general_manager');
create policy role_perms_no_client_access on public.role_perms
  for select to authenticated using (false);

create policy fin_years_select on public.fin_years for select to authenticated
  using (public.has_perm('fin_students') or public.has_perm('expenses') or public.has_perm('reports'));
create policy fin_years_insert on public.fin_years for insert to authenticated
  with check (public.has_perm('fin_students') or public.has_perm('expenses'));

create policy fin_students_select on public.fin_students for select to authenticated
  using (public.has_perm('fin_students'));
create policy expenses_select on public.expenses for select to authenticated
  using (public.has_perm('expenses'));
create policy audit_log_select_manager on public.audit_log for select to authenticated
  using (public.my_role() = 'general_manager');

create policy school_classes_select on public.school_classes for select to authenticated
  using (public.has_perm('classes') or public.has_perm('students') or public.has_perm('academics') or public.has_perm('fin_students'));
create policy school_classes_insert on public.school_classes for insert to authenticated
  with check (public.has_perm('classes'));
create policy school_classes_update on public.school_classes for update to authenticated
  using (public.has_perm('classes')) with check (public.has_perm('classes'));

create policy students_select on public.students for select to authenticated
  using (public.has_perm('students'));
create policy students_insert on public.students for insert to authenticated
  with check (public.can_manage_school() and public.has_perm('students'));
create policy students_update on public.students for update to authenticated
  using (public.can_manage_school() and public.has_perm('students'))
  with check (public.can_manage_school() and public.has_perm('students'));

create policy employees_select_id_only on public.employees for select to authenticated
  using (public.can_manage_school() and public.has_perm('staff'));
create policy employees_insert on public.employees for insert to authenticated
  with check (public.can_manage_school() and public.has_perm('staff'));
create policy employees_update on public.employees for update to authenticated
  using (public.can_manage_school() and public.has_perm('staff'))
  with check (public.can_manage_school() and public.has_perm('staff'));

create policy admissions_select on public.admission_applications for select to authenticated
  using (public.has_perm('admissions'));
create policy admissions_insert on public.admission_applications for insert to authenticated
  with check (public.can_manage_school() and public.has_perm('admissions'));
create policy admissions_update on public.admission_applications for update to authenticated
  using (public.can_manage_school() and public.has_perm('admissions'))
  with check (public.can_manage_school() and public.has_perm('admissions'));

create policy subjects_select on public.school_subjects for select to authenticated
  using (public.has_perm('academics') or public.has_perm('classes'));
create policy subjects_insert on public.school_subjects for insert to authenticated
  with check (public.can_manage_school() and public.has_perm('academics'));
create policy subjects_update on public.school_subjects for update to authenticated
  using (public.can_manage_school() and public.has_perm('academics'))
  with check (public.can_manage_school() and public.has_perm('academics'));

create policy attendance_select on public.attendance_records for select to authenticated
  using (public.has_perm('attendance'));
create policy attendance_insert on public.attendance_records for insert to authenticated
  with check (public.can_manage_school() and public.has_perm('attendance'));
create policy attendance_update on public.attendance_records for update to authenticated
  using (public.can_manage_school() and public.has_perm('attendance'))
  with check (public.can_manage_school() and public.has_perm('attendance'));

create policy behavior_select on public.behavior_records for select to authenticated
  using (public.has_perm('attendance'));
create policy behavior_insert on public.behavior_records for insert to authenticated
  with check (public.can_manage_school() and public.has_perm('attendance'));
create policy behavior_update on public.behavior_records for update to authenticated
  using (public.can_manage_school() and public.has_perm('attendance'))
  with check (public.can_manage_school() and public.has_perm('attendance'));

create policy grades_select on public.student_grades for select to authenticated
  using (public.has_perm('academics'));
create policy grades_insert on public.student_grades for insert to authenticated
  with check (public.can_manage_school() and public.has_perm('academics'));
create policy grades_update on public.student_grades for update to authenticated
  using (public.can_manage_school() and public.has_perm('academics'))
  with check (public.can_manage_school() and public.has_perm('academics'));

create policy timetable_select on public.class_timetable for select to authenticated
  using (public.has_perm('academics') or public.has_perm('classes'));
create policy timetable_insert on public.class_timetable for insert to authenticated
  with check (public.can_manage_school() and public.has_perm('academics'));
create policy timetable_update on public.class_timetable for update to authenticated
  using (public.can_manage_school() and public.has_perm('academics'))
  with check (public.can_manage_school() and public.has_perm('academics'));

create policy promotions_select on public.student_promotions for select to authenticated
  using (public.can_manage_school() and public.has_perm('students'));
create policy promotions_insert on public.student_promotions for insert to authenticated
  with check (public.can_manage_school() and public.has_perm('students'));

create policy student_fin_payments_select on public.student_fin_payments for select to authenticated
  using (public.has_perm('fin_students'));
create policy expense_payments_select on public.expense_payments for select to authenticated
  using (public.has_perm('expenses'));

-- Remove legacy broad table grants and then grant only the operations used by the app.
revoke all on table public.profiles, public.role_perms, public.fin_years, public.fin_students,
  public.expenses, public.audit_log, public.school_classes, public.students, public.employees,
  public.admission_applications, public.school_subjects, public.attendance_records,
  public.behavior_records, public.student_grades, public.class_timetable,
  public.student_promotions, public.student_fin_payments, public.expense_payments
from public, anon, authenticated;

-- Read-only profile discovery is bounded by profiles_select_own_or_manager.
grant select on public.profiles to authenticated;
-- No client access to the mutable legacy permission matrix.
-- The fixed allow-list in has_perm() is the authorization source.

grant select, insert on public.fin_years to authenticated;
grant select on public.fin_students, public.expenses, public.audit_log,
  public.student_fin_payments, public.expense_payments to authenticated;
grant select, insert, update on public.school_classes to authenticated;
grant select, insert, update on public.students to authenticated;
grant select (id) on public.employees to authenticated;
grant insert, update on public.employees to authenticated;
grant select on public.employee_directory to authenticated;
grant select, insert, update on public.admission_applications to authenticated;
grant select, insert, update on public.school_subjects to authenticated;
grant select, insert, update on public.attendance_records to authenticated;
grant select, insert, update on public.behavior_records to authenticated;
grant select, insert, update on public.student_grades to authenticated;
grant select, insert, update on public.class_timetable to authenticated;
grant select, insert on public.student_promotions to authenticated;

revoke all on public.role_perms from public, anon, authenticated;
revoke insert, update, delete on public.profiles from public, anon, authenticated;
revoke insert, update, delete on public.fin_students, public.expenses,
  public.student_fin_payments, public.expense_payments, public.audit_log
from public, anon, authenticated;
revoke delete on public.school_classes, public.students, public.employees,
  public.admission_applications, public.school_subjects, public.attendance_records,
  public.behavior_records, public.student_grades, public.class_timetable,
  public.student_promotions from public, anon, authenticated;
revoke all on sequence public.fin_students_id_seq, public.expenses_id_seq from public, anon, authenticated;

-- No destructive DELETE grant or policy exists for user-facing records. Finance writes remain
-- exclusively inside permission-checked SECURITY DEFINER RPCs from migration 002.

-- A viewer has the same base permission names as staff directory readers, but cannot perform
-- write policies. This function prevents the promotion RPC from treating viewer-read as write.
create or replace function public.promote_class_students(p_from_class_id uuid,p_to_class_id uuid,p_school_year text)
returns integer
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare moved integer := 0; row_student record;
begin
  if not public.can_manage_school() or not public.has_perm('students') then
    raise exception 'غير مصرح بترفيع الطلاب';
  end if;
  if p_from_class_id is null or p_to_class_id is null or p_from_class_id = p_to_class_id then
    raise exception 'يجب اختيار صفين مختلفين';
  end if;
  if not exists(select 1 from public.school_classes where id=p_from_class_id and active) then
    raise exception 'الصف المصدر غير موجود أو غير نشط';
  end if;
  if not exists(select 1 from public.school_classes where id=p_to_class_id and active) then
    raise exception 'الصف الهدف غير موجود أو غير نشط';
  end if;
  for row_student in
    select id from public.students where class_id=p_from_class_id and status='enrolled' for update
  loop
    insert into public.student_promotions(student_id,from_class_id,to_class_id,school_year,action,acted_by)
    values(row_student.id,p_from_class_id,p_to_class_id,p_school_year,'promoted',auth.uid());
    update public.students set class_id=p_to_class_id,updated_at=now() where id=row_student.id;
    moved := moved + 1;
  end loop;
  return moved;
end
$$;

-- The admin user-management API uses the service-role key only on the server. No client-side
-- profile write/RPC is granted. Keep every business SECURITY DEFINER RPC away from anon/public.
revoke all on function public.my_role() from public, anon;
revoke all on function public.has_perm(text) from public, anon;
revoke all on function public.can_manage_school() from public, anon;
grant execute on function public.my_role() to authenticated;
grant execute on function public.has_perm(text) to authenticated;
grant execute on function public.can_manage_school() to authenticated;

revoke all on function public.accept_admission(uuid) from public, anon;
revoke all on function public.import_finance_students(text,integer,jsonb) from public, anon;
revoke all on function public.record_student_fin_payment(bigint,numeric,date,text,text,text) from public, anon;
revoke all on function public.record_expense_payment(bigint,numeric,date,text,text,text) from public, anon;
revoke all on function public.update_fin_student(bigint,numeric,text,numeric,text) from public, anon;
revoke all on function public.void_fin_student(bigint,text) from public, anon;
revoke all on function public.create_expense(text,text,integer,text,text,uuid,numeric,numeric,numeric,text,date,jsonb) from public, anon;
revoke all on function public.update_expense(bigint,text,text,text,uuid,numeric,numeric,numeric,text,date,jsonb) from public, anon;
revoke all on function public.void_expense(bigint,text) from public, anon;
revoke all on function public.promote_class_students(uuid,uuid,text) from public, anon;

grant execute on function public.accept_admission(uuid) to authenticated;
grant execute on function public.import_finance_students(text,integer,jsonb) to authenticated;
grant execute on function public.record_student_fin_payment(bigint,numeric,date,text,text,text) to authenticated;
grant execute on function public.record_expense_payment(bigint,numeric,date,text,text,text) to authenticated;
grant execute on function public.update_fin_student(bigint,numeric,text,numeric,text) to authenticated;
grant execute on function public.void_fin_student(bigint,text) to authenticated;
grant execute on function public.create_expense(text,text,integer,text,text,uuid,numeric,numeric,numeric,text,date,jsonb) to authenticated;
grant execute on function public.update_expense(bigint,text,text,text,uuid,numeric,numeric,numeric,text,date,jsonb) to authenticated;
grant execute on function public.void_expense(bigint,text) to authenticated;
grant execute on function public.promote_class_students(uuid,uuid,text) to authenticated;

commit;

begin;

-- Pin search_path on every SECURITY DEFINER/RPC/trigger function already present in the source migrations.
alter function public.on_new_user() set search_path = pg_catalog, public, pg_temp;
alter function public.audit() set search_path = pg_catalog, public, pg_temp;
alter function public.accept_admission(uuid) set search_path = pg_catalog, public, pg_temp;
alter function public.import_finance_students(text,integer,jsonb) set search_path = pg_catalog, public, pg_temp;
alter function public.record_student_fin_payment(bigint,numeric,date,text,text,text) set search_path = pg_catalog, public, pg_temp;
alter function public.record_expense_payment(bigint,numeric,date,text,text,text) set search_path = pg_catalog, public, pg_temp;
alter function public.chk_expense() set search_path = pg_catalog, public, pg_temp;
alter function public.update_fin_student(bigint,numeric,text,numeric,text) set search_path = pg_catalog, public, pg_temp;
alter function public.void_fin_student(bigint,text) set search_path = pg_catalog, public, pg_temp;
alter function public.create_expense(text,text,integer,text,text,uuid,numeric,numeric,numeric,text,date,jsonb) set search_path = pg_catalog, public, pg_temp;
alter function public.update_expense(bigint,text,text,text,uuid,numeric,numeric,numeric,text,date,jsonb) set search_path = pg_catalog, public, pg_temp;
alter function public.void_expense(bigint,text) set search_path = pg_catalog, public, pg_temp;

-- Trigger routines are callable by existing triggers but not directly by API roles.
revoke all on function public.audit() from public, anon, authenticated;
revoke all on function public.on_new_user() from public, anon, authenticated;
revoke all on function public.chk_expense() from public, anon, authenticated;
revoke all on function public.guard_employee_salary() from public, anon, authenticated;
revoke all on function public.guard_last_general_manager() from public, anon, authenticated;
commit;
