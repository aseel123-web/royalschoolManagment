-- Royal School: period-aware class management and data-preserving class operations.
-- Apply after migrations 002 and 003. No rows or tables are deleted or rewritten.
begin;

-- Optional class notes; existing class rows remain unchanged and may keep NULL.
alter table public.school_classes add column if not exists notes text;

-- Viewer may open class rosters, but class writes remain limited to school managers.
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
insert into public.role_perms(role,perm) values ('viewer','classes'),('viewer','dashboard') on conflict (role,perm) do nothing;

drop policy if exists school_classes_select on public.school_classes;
drop policy if exists school_classes_insert on public.school_classes;
drop policy if exists school_classes_update on public.school_classes;
drop policy if exists school_classes_delete on public.school_classes;
create policy school_classes_select on public.school_classes for select to authenticated
  using (public.has_perm('classes') or public.has_perm('students') or public.has_perm('academics') or public.has_perm('fin_students'));
create policy school_classes_insert on public.school_classes for insert to authenticated
  with check (public.can_manage_school() and public.has_perm('classes'));
create policy school_classes_update on public.school_classes for update to authenticated
  using (public.can_manage_school() and public.has_perm('classes'))
  with check (public.can_manage_school() and public.has_perm('classes'));
create policy school_classes_delete on public.school_classes for delete to authenticated
  using (public.can_manage_school() and public.has_perm('classes'));
grant select, insert, update, delete on public.school_classes to authenticated;

-- Replace the existing SET NULL/CASCADE class references with RESTRICT, preserving
-- every reference and preventing a class delete from detaching students/history or
-- cascading deletion of timetable rows. NOT VALID avoids rewriting/scanning old rows;
-- the previous constraints already enforced these relationships.
alter table public.students drop constraint if exists students_class_id_fkey;
alter table public.students add constraint students_class_id_fkey
  foreign key (class_id) references public.school_classes(id) on delete restrict not valid;
alter table public.admission_applications drop constraint if exists admission_applications_desired_class_id_fkey;
alter table public.admission_applications add constraint admission_applications_desired_class_id_fkey
  foreign key (desired_class_id) references public.school_classes(id) on delete restrict not valid;
alter table public.class_timetable drop constraint if exists class_timetable_class_id_fkey;
alter table public.class_timetable add constraint class_timetable_class_id_fkey
  foreign key (class_id) references public.school_classes(id) on delete restrict not valid;
alter table public.student_promotions drop constraint if exists student_promotions_from_class_id_fkey;
alter table public.student_promotions add constraint student_promotions_from_class_id_fkey
  foreign key (from_class_id) references public.school_classes(id) on delete restrict not valid;
alter table public.student_promotions drop constraint if exists student_promotions_to_class_id_fkey;
alter table public.student_promotions add constraint student_promotions_to_class_id_fkey
  foreign key (to_class_id) references public.school_classes(id) on delete restrict not valid;

create or replace function public.guard_school_class_relations()
returns trigger
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  n_students bigint;
  n_admissions bigint;
  n_timetable bigint;
  n_promotions bigint;
begin
  if tg_op = 'UPDATE' and new.shift is distinct from old.shift then
    select count(*) into n_students from public.students where class_id = old.id;
    select count(*) into n_admissions from public.admission_applications where desired_class_id = old.id;
    select count(*) into n_timetable from public.class_timetable where class_id = old.id;
    select count(*) into n_promotions from public.student_promotions where from_class_id = old.id or to_class_id = old.id;
    if n_students+n_admissions+n_timetable+n_promotions > 0 then
      raise exception 'لا يمكن نقل الصف بين الفترتين ما دامت هناك طلاب أو طلبات أو جداول أو سجلات ترفيع مرتبطة به';
    end if;
  elsif tg_op = 'DELETE' then
    select count(*) into n_students from public.students where class_id = old.id;
    select count(*) into n_admissions from public.admission_applications where desired_class_id = old.id;
    select count(*) into n_timetable from public.class_timetable where class_id = old.id;
    select count(*) into n_promotions from public.student_promotions where from_class_id = old.id or to_class_id = old.id;
    if n_students+n_admissions+n_timetable+n_promotions > 0 then
      raise exception 'لا يمكن حذف الصف: توجد طلاب أو طلبات أو جداول أو سجلات ترفيع مرتبطة به. أوقف الصف بدلًا من حذف البيانات';
    end if;
    return old;
  end if;
  return new;
end
$$;
revoke all on function public.guard_school_class_relations() from public, anon, authenticated;
drop trigger if exists school_class_guard_relations on public.school_classes;
create trigger school_class_guard_relations before update of shift or delete on public.school_classes
  for each row execute function public.guard_school_class_relations();

-- Append-only audit trail for permitted class insert/update/delete operations.
create or replace function public.audit_school_class_change()
returns trigger
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  insert into public.audit_log(user_id, role, action, detail)
  values (
    auth.uid(),
    public.my_role(),
    'school_classes ' || tg_op,
    jsonb_build_object(
      'class_id', coalesce(new.id, old.id),
      'old', case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) else null end,
      'new', case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) else null end,
      'at', now()
    )
  );
  if tg_op = 'DELETE' then return old; end if;
  return new;
end
$$;
revoke all on function public.audit_school_class_change() from public, anon, authenticated;
drop trigger if exists audit_school_class_change on public.school_classes;
create trigger audit_school_class_change after insert or update or delete on public.school_classes
  for each row execute function public.audit_school_class_change();

commit;
