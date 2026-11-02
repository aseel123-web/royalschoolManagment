-- Royal School teacher-management extension.
-- Additive: preserves all existing employee, timetable, expense and evaluation rows.
-- Requires the existing school schema/security/period migrations (002, 003, 006, 007).
-- Apply only after reviewing the live schema and testing on a staging project.
begin;

-- Normalize Arabic/Persian digits and formatting separators for identity/employee keys.
create or replace function public.teacher_unique_key(p_value text)
returns text
language sql immutable parallel safe
set search_path = pg_catalog
as $$
  select regexp_replace(
    translate(lower(btrim(coalesce(p_value,''))), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'),
    '[-[:space:]–—]+', '', 'g'
  )
$$;
revoke all on function public.teacher_unique_key(text) from public, anon;
grant execute on function public.teacher_unique_key(text) to authenticated;

-- Fail safely, before adding uniqueness, if legacy formatting already hides duplicates.
do $$
begin
  if exists (
    select public.teacher_unique_key(national_id)
    from public.employees
    where nullif(public.teacher_unique_key(national_id),'') is not null
    group by public.teacher_unique_key(national_id) having count(*) > 1
  ) then raise exception 'توجد أرقام هوية مكررة بعد توحيد الأرقام والفواصل؛ راجعها قبل تطبيق الترحيل. لم تُعدّل أي بيانات'; end if;
  if exists (
    select public.teacher_unique_key(employee_no)
    from public.employees
    where nullif(public.teacher_unique_key(employee_no),'') is not null
    group by public.teacher_unique_key(employee_no) having count(*) > 1
  ) then raise exception 'توجد أرقام وظيفية مكررة بعد توحيد الأرقام والفواصل؛ راجعها قبل تطبيق الترحيل. لم تُعدّل أي بيانات'; end if;
end
$$;
create unique index if not exists employees_national_id_normalized_uq
  on public.employees (public.teacher_unique_key(national_id))
  where nullif(public.teacher_unique_key(national_id),'') is not null;
create unique index if not exists employees_employee_no_normalized_uq
  on public.employees (public.teacher_unique_key(employee_no))
  where nullif(public.teacher_unique_key(employee_no),'') is not null;

alter table public.employees add column if not exists gender text;
alter table public.employees add column if not exists birth_date date;
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.employees'::regclass
      and conname = 'employees_gender_check'
  ) then
    alter table public.employees
      add constraint employees_gender_check
      check (gender is null or gender in ('ذكر','أنثى','غير محدد')) not valid;
  end if;
end
$$;

-- A teacher has one employee record and zero, one or two shift links.
-- Existing rows are not assigned a shift automatically because the correct period is unknown.
create table if not exists public.employee_shifts (
  employee_id uuid not null references public.employees(id) on delete cascade,
  shift text not null check (shift in ('الفترة الصباحية','الفترة المسائية')),
  created_at timestamptz not null default now(),
  primary key (employee_id, shift)
);
alter table public.employee_shifts enable row level security;
drop policy if exists employee_shifts_manager_select on public.employee_shifts;
create policy employee_shifts_manager_select on public.employee_shifts
  for select to authenticated
  using (public.can_manage_school() and public.has_perm('manage_staff'));
revoke all on public.employee_shifts from public, anon, authenticated;

-- Keep the existing employee_directory API while appending only the teacher fields.
-- New personal fields are masked for viewer accounts. Salary remains general-manager-only.
create or replace view public.employee_directory
with (security_barrier = true)
as
select
  e.id,
  e.full_name,
  case when public.my_role() in ('general_manager','admin_staff') then e.national_id else null end as national_id,
  e.employee_no,
  e.job_title,
  e.phone,
  e.subject,
  e.staff_type,
  case when public.my_role() = 'general_manager' then e.salary_due else null end as salary_due,
  e.active,
  e.notes,
  e.created_at,
  e.updated_at,
  case when public.my_role() in ('general_manager','admin_staff') then e.gender else null end as gender,
  case when public.my_role() in ('general_manager','admin_staff') then e.birth_date else null end as birth_date,
  array(
    select es.shift from public.employee_shifts as es
    where es.employee_id = e.id
    order by es.shift
  ) as shifts
from public.employees as e
where
  (public.my_role() in ('general_manager','admin_staff') and public.has_perm('staff'))
  or (public.my_role() = 'viewer' and e.staff_type = 'teacher' and public.has_perm('staff'));

create or replace function public.save_teacher(
  p_teacher_id uuid,
  p_full_name text,
  p_national_id text,
  p_employee_no text,
  p_job_title text,
  p_subject text,
  p_gender text,
  p_birth_date date,
  p_phone text,
  p_shifts text[],
  p_active boolean,
  p_notes text
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  teacher_id uuid;
  normalized_phone_digits text;
  normalized_national_id text;
  normalized_employee_no text;
begin
  if not public.can_manage_school() or not public.has_perm('manage_staff') then
    raise exception 'غير مصرح بإدارة المعلمين';
  end if;
  if nullif(trim(coalesce(p_full_name,'')), '') is null then
    raise exception 'اسم المعلم مطلوب';
  end if;
  p_full_name := regexp_replace(trim(p_full_name),'\s+',' ','g');
  if cardinality(regexp_split_to_array(p_full_name,' ')) < 4 or length(p_full_name) > 200 then
    raise exception 'أدخل الاسم الرباعي للمعلم ضمن 200 حرف';
  end if;
  if nullif(trim(coalesce(p_employee_no,'')), '') is null
     and nullif(trim(coalesce(p_national_id,'')), '') is null then
    raise exception 'يجب إدخال الرقم الوظيفي أو رقم الهوية على الأقل';
  end if;
  if length(coalesce(p_employee_no,'')) > 80 then raise exception 'الرقم الوظيفي أطول من الحد المسموح'; end if;
  if length(coalesce(p_national_id,'')) > 80 then raise exception 'رقم الهوية أطول من الحد المسموح'; end if;
  if nullif(trim(coalesce(p_national_id,'')),'') is not null then
    p_national_id := public.teacher_unique_key(p_national_id);
    if p_national_id !~ '^[0-9]{5,20}$' then raise exception 'رقم الهوية يجب أن يتكون من 5 إلى 20 رقمًا'; end if;
  end if;
  if length(coalesce(p_job_title,'')) > 100 or length(coalesce(p_subject,'')) > 100 then
    raise exception 'المسمى الوظيفي أو التخصص أطول من الحد المسموح';
  end if;
  normalized_national_id := nullif(public.teacher_unique_key(p_national_id),'');
  normalized_employee_no := nullif(public.teacher_unique_key(p_employee_no),'');
  if (normalized_national_id is not null and exists (
        select 1 from public.employees e
        where e.id is distinct from p_teacher_id
          and public.teacher_unique_key(e.national_id)=normalized_national_id
      )) or (normalized_employee_no is not null and exists (
        select 1 from public.employees e
        where e.id is distinct from p_teacher_id
          and public.teacher_unique_key(e.employee_no)=normalized_employee_no
      )) then
    raise exception 'الرقم الوظيفي أو رقم الهوية مسجل لموظف آخر';
  end if;
  if nullif(trim(coalesce(p_job_title,'')), '') is null
     or nullif(trim(coalesce(p_subject,'')), '') is null then
    raise exception 'المسمى الوظيفي والتخصص مطلوبان';
  end if;
  if p_gender is null or p_gender not in ('ذكر','أنثى','غير محدد') then
    raise exception 'قيمة الجنس غير صالحة';
  end if;
  if p_birth_date is null or p_birth_date > current_date
     or p_birth_date < (current_date - interval '120 years')::date then
    raise exception 'تاريخ الميلاد غير صالح';
  end if;
  normalized_phone_digits := regexp_replace(
    translate(coalesce(p_phone,''),'٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹','01234567890123456789'),
    '[^0-9]','','g'
  );
  if coalesce(p_phone,'') !~ '^[+0-9٠-٩۰-۹() .-]{7,25}$'
     or length(normalized_phone_digits) < 7 or length(normalized_phone_digits) > 15 then
    raise exception 'رقم الجوال غير صالح';
  end if;
  if coalesce(cardinality(p_shifts),0) not between 1 and 2
     or exists (select 1 from unnest(coalesce(p_shifts, array[]::text[])) as s(shift)
                where s.shift is null or s.shift not in ('الفترة الصباحية','الفترة المسائية'))
     or cardinality(p_shifts) <> (select count(distinct s.shift) from unnest(p_shifts) as s(shift)) then
    raise exception 'اختر الفترة الصباحية أو المسائية أو كلتيهما';
  end if;
  if length(coalesce(p_notes,'')) > 4000 then
    raise exception 'الملاحظات تتجاوز الحد المسموح';
  end if;

  if p_teacher_id is null then
    insert into public.employees (
      full_name,national_id,employee_no,job_title,phone,subject,staff_type,active,notes,gender,birth_date,updated_at
    ) values (
      trim(p_full_name),nullif(trim(coalesce(p_national_id,'')),''),nullif(trim(coalesce(p_employee_no,'')),''),
      trim(p_job_title),trim(p_phone),trim(p_subject),'teacher',coalesce(p_active,true),coalesce(p_notes,''),p_gender,p_birth_date,now()
    ) returning id into teacher_id;
  else
    update public.employees set
      full_name=trim(p_full_name),
      national_id=nullif(trim(coalesce(p_national_id,'')),''),
      employee_no=nullif(trim(coalesce(p_employee_no,'')),''),
      job_title=trim(p_job_title),
      phone=trim(p_phone),
      subject=trim(p_subject),
      active=coalesce(p_active,true),
      notes=coalesce(p_notes,''),
      gender=p_gender,
      birth_date=p_birth_date,
      updated_at=now()
    where id=p_teacher_id and staff_type='teacher'
    returning id into teacher_id;
    if teacher_id is null then raise exception 'سجل المعلم غير موجود'; end if;
  end if;

  delete from public.employee_shifts where employee_id=teacher_id;
  insert into public.employee_shifts(employee_id,shift)
    select teacher_id, s.shift from unnest(p_shifts) as s(shift);
  return teacher_id;
exception
  when unique_violation then
    raise exception 'الرقم الوظيفي أو رقم الهوية مسجل لموظف آخر';
end
$$;

-- Per-row exception blocks are PostgreSQL subtransactions: one invalid/duplicate row
-- rolls back only itself while successful rows in the same import remain committed.
create or replace function public.import_teachers(p_records jsonb)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  item jsonb;
  row_number bigint;
  saved_id uuid;
  shifts_value text[];
  results jsonb := '[]'::jsonb;
begin
  if not public.can_manage_school() or not public.has_perm('manage_staff') then
    raise exception 'غير مصرح باستيراد المعلمين';
  end if;
  if p_records is null or jsonb_typeof(p_records) <> 'array' then
    raise exception 'صيغة ملف الاستيراد غير صالحة';
  end if;
  if jsonb_array_length(p_records) > 500 then
    raise exception 'الحد الأقصى للاستيراد 500 سجل';
  end if;

  for item, row_number in
    select value, ordinality from jsonb_array_elements(p_records) with ordinality
  loop
    begin
      if jsonb_typeof(item->'shifts') <> 'array' then
        raise exception 'الفترة الدراسية غير صالحة';
      end if;
      select array_agg(value) into shifts_value
      from jsonb_array_elements_text(item->'shifts') as shift_values(value);
      saved_id := public.save_teacher(
        null,
        item->>'full_name',
        item->>'national_id',
        item->>'employee_no',
        item->>'job_title',
        item->>'subject',
        item->>'gender',
        (item->>'birth_date')::date,
        item->>'phone',
        shifts_value,
        true,
        ''
      );
      results := results || jsonb_build_array(jsonb_build_object('row',row_number,'ok',true,'id',saved_id));
    exception when others then
      results := results || jsonb_build_array(jsonb_build_object('row',row_number,'ok',false,'error',sqlerrm));
    end;
  end loop;
  return jsonb_build_object('total',jsonb_array_length(p_records),'results',results);
end
$$;

-- Status-only updates remain possible for legacy teachers whose new profile fields are null.
create or replace function public.set_teacher_active(p_teacher_id uuid, p_active boolean)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if not public.can_manage_school() or not public.has_perm('manage_staff') then
    raise exception 'غير مصرح بإدارة المعلمين';
  end if;
  if p_active is null then raise exception 'حالة المعلم غير صالحة'; end if;
  update public.employees set active=p_active,updated_at=now()
  where id=p_teacher_id and staff_type='teacher';
  if not found then raise exception 'سجل المعلم غير موجود'; end if;
  return true;
end
$$;

-- Safe removal: any foreign-key reference causes archive (active=false), never data loss.
-- Physical deletion is available to the general manager only and only when no history refers to the employee.
create or replace function public.remove_teacher(p_teacher_id uuid)
returns text
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  reference record;
  has_reference boolean := false;
begin
  if not public.can_manage_school() or not public.has_perm('manage_staff') then
    raise exception 'غير مصرح بإدارة المعلمين';
  end if;
  if not exists (select 1 from public.employees where id=p_teacher_id and staff_type='teacher') then
    raise exception 'سجل المعلم غير موجود';
  end if;

  for reference in
    select
      c.conrelid::regclass as referencing_table,
      array_agg(source_att.attname order by key_col.ordinality) as source_columns,
      array_agg(target_att.attname order by key_col.ordinality) as target_columns
    from pg_constraint as c
    cross join lateral unnest(c.conkey) with ordinality as key_col(attnum, ordinality)
    join pg_attribute as source_att on source_att.attrelid=c.conrelid and source_att.attnum=key_col.attnum
    join pg_attribute as target_att on target_att.attrelid=c.confrelid and target_att.attnum=c.confkey[key_col.ordinality]
    where c.contype='f'
      and c.confrelid='public.employees'::regclass
      and c.conrelid <> 'public.employee_shifts'::regclass
    group by c.conrelid,c.conname
  loop
    -- Unknown or composite references are treated conservatively as historical links.
    if cardinality(reference.source_columns) <> 1 or reference.target_columns[1] <> 'id' then
      has_reference := true;
      exit;
    end if;
    execute format('select exists (select 1 from %s where %I = $1)',
      reference.referencing_table, reference.source_columns[1])
      into has_reference using p_teacher_id;
    if has_reference then exit; end if;
  end loop;

  if has_reference or public.my_role() <> 'general_manager' then
    update public.employees set active=false,updated_at=now() where id=p_teacher_id;
    return 'archived';
  end if;

  delete from public.employees where id=p_teacher_id and staff_type='teacher';
  return 'deleted';
end
$$;

revoke all on function public.save_teacher(uuid,text,text,text,text,text,text,date,text,text[],boolean,text) from public, anon, authenticated;
revoke all on function public.import_teachers(jsonb) from public, anon, authenticated;
revoke all on function public.set_teacher_active(uuid,boolean) from public, anon, authenticated;
revoke all on function public.remove_teacher(uuid) from public, anon, authenticated;
grant execute on function public.save_teacher(uuid,text,text,text,text,text,text,date,text,text[],boolean,text) to authenticated;
grant execute on function public.import_teachers(jsonb) to authenticated;
grant execute on function public.set_teacher_active(uuid,boolean) to authenticated;
grant execute on function public.remove_teacher(uuid) to authenticated;

commit;
