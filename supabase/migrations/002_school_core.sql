-- Royal School additive migration for the Supabase/PostgreSQL schema.
-- Apply after reviewing on the intended Supabase project. No existing rows/tables are dropped.
begin;

create table if not exists public.school_classes (
  id uuid primary key default gen_random_uuid(),
  grade integer not null check (grade between 0 and 12),
  name text not null,
  section text not null default 'أ',
  shift text not null default 'الفترة الصباحية' check (shift in ('الفترة الصباحية','الفترة المسائية')),
  school_year text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (grade, section, shift, school_year)
);

create table if not exists public.students (
  id uuid primary key default gen_random_uuid(),
  full_name text not null check (length(trim(full_name)) > 0),
  national_id text not null unique check (length(trim(national_id)) > 0),
  guardian_phone text not null default '',
  alternate_phone text not null default '',
  class_id uuid references public.school_classes(id) on delete set null,
  status text not null default 'enrolled' check (status in ('enrolled','withdrawn','graduated')),
  notes text not null default '',
  enrolled_at date not null default current_date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists students_name_idx on public.students (full_name);
create index if not exists students_class_status_idx on public.students (class_id,status);

create table if not exists public.employees (
  id uuid primary key default gen_random_uuid(),
  full_name text not null check (length(trim(full_name)) > 0),
  national_id text,
  employee_no text,
  job_title text not null default '',
  phone text not null default '',
  subject text not null default '',
  salary_due numeric(12,2) not null default 0 check (salary_due >= 0),
  active boolean not null default true,
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists employees_national_id_uq on public.employees(national_id) where national_id is not null and national_id <> '';
create unique index if not exists employees_no_uq on public.employees(employee_no) where employee_no is not null and employee_no <> '';
create index if not exists employees_name_idx on public.employees(full_name);

create table if not exists public.admission_applications (
  id uuid primary key default gen_random_uuid(),
  full_name text not null check (length(trim(full_name)) > 0),
  national_id text not null,
  guardian_phone text not null default '',
  desired_class_id uuid references public.school_classes(id) on delete set null,
  status text not null default 'pending' check (status in ('pending','accepted','rejected')),
  application_date date not null default current_date,
  notes text not null default '',
  student_id uuid references public.students(id) on delete set null,
  decided_by uuid references auth.users(id) on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists admission_status_date_idx on public.admission_applications(status,application_date desc);

create table if not exists public.school_subjects (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (length(trim(name)) > 0),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.attendance_records (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete restrict,
  attendance_date date not null,
  status text not null check (status in ('present','absent','late','excused')),
  notes text not null default '',
  recorded_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique(student_id,attendance_date)
);
create index if not exists attendance_date_status_idx on public.attendance_records(attendance_date,status);

create table if not exists public.behavior_records (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete restrict,
  kind text not null check (kind in ('commendation','incident')),
  detail text not null check (length(trim(detail)) > 0),
  recorded_at date not null default current_date,
  notes text not null default '',
  recorded_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists behavior_student_date_idx on public.behavior_records(student_id,recorded_at desc);

create table if not exists public.student_grades (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete restrict,
  subject_id uuid not null references public.school_subjects(id) on delete restrict,
  term text not null,
  score numeric(8,2) not null check (score >= 0),
  max_score numeric(8,2) not null default 100 check (max_score > 0),
  notes text not null default '',
  recorded_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  unique(student_id,subject_id,term),
  check (score <= max_score)
);
create index if not exists grades_term_idx on public.student_grades(term,subject_id);

create table if not exists public.class_timetable (
  id uuid primary key default gen_random_uuid(),
  class_id uuid not null references public.school_classes(id) on delete cascade,
  subject_id uuid not null references public.school_subjects(id) on delete restrict,
  employee_id uuid references public.employees(id) on delete set null,
  weekday smallint not null check (weekday between 0 and 6),
  period smallint not null check (period between 1 and 12),
  school_year text not null,
  created_at timestamptz not null default now(),
  unique(class_id,weekday,period,school_year)
);

create table if not exists public.student_promotions (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete restrict,
  from_class_id uuid references public.school_classes(id) on delete set null,
  to_class_id uuid references public.school_classes(id) on delete set null,
  school_year text not null,
  action text not null default 'promoted' check (action in ('promoted','withdrawn','reinstated')),
  acted_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

-- Preserve the supplied financial tables; add nullable links so pre-existing rows remain valid.
alter table public.fin_students add column if not exists student_id uuid references public.students(id) on delete set null;
alter table public.expenses add column if not exists employee_id uuid references public.employees(id) on delete set null;
alter table public.expenses add column if not exists details jsonb not null default '{}'::jsonb;
create index if not exists fin_students_student_idx on public.fin_students(student_id,year,month);
create index if not exists fin_students_year_month_idx on public.fin_students(year,month) where not voided;
create index if not exists expenses_year_month_cat_idx on public.expenses(year,month,cat) where not voided;
create index if not exists expenses_employee_idx on public.expenses(employee_id) where employee_id is not null;

-- Existing financial rows used caller-generated IDs. Add defaults for new rows without rewriting old keys.
create sequence if not exists public.fin_students_id_seq;
alter sequence public.fin_students_id_seq owned by public.fin_students.id;
alter table public.fin_students alter column id set default nextval('public.fin_students_id_seq');
select setval('public.fin_students_id_seq', greatest(coalesce((select max(id) from public.fin_students),0)+1,1), false);
create sequence if not exists public.expenses_id_seq;
alter sequence public.expenses_id_seq owned by public.expenses.id;
alter table public.expenses alter column id set default nextval('public.expenses_id_seq');
select setval('public.expenses_id_seq', greatest(coalesce((select max(id) from public.expenses),0)+1,1), false);

create table if not exists public.student_fin_payments (
  id uuid primary key default gen_random_uuid(),
  fin_student_id bigint not null references public.fin_students(id) on delete restrict,
  amount numeric(12,2) not null check (amount > 0),
  payment_date date not null default current_date,
  method text not null default '',
  receipt_no text not null default '',
  notes text not null default '',
  recorded_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists student_fin_payments_parent_idx on public.student_fin_payments(fin_student_id,payment_date desc);

create table if not exists public.expense_payments (
  id uuid primary key default gen_random_uuid(),
  expense_id bigint not null references public.expenses(id) on delete restrict,
  amount numeric(12,2) not null check (amount > 0),
  payment_date date not null default current_date,
  method text not null default '',
  receipt_no text not null default '',
  notes text not null default '',
  recorded_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists expense_payments_parent_idx on public.expense_payments(expense_id,payment_date desc);

-- Least-privilege defaults. Existing role edits are preserved by ON CONFLICT DO NOTHING.
insert into public.role_perms(role,perm) values
 ('المدير العام','students'),('المدير العام','staff'),('المدير العام','classes'),('المدير العام','admissions'),
 ('المدير العام','attendance'),('المدير العام','academics'),('المدير العام','fin_students'),('المدير العام','expenses'),('المدير العام','reports'),('المدير العام','users'),
 ('مدير المدرسة','students'),('مدير المدرسة','staff'),('مدير المدرسة','classes'),('مدير المدرسة','admissions'),('مدير المدرسة','attendance'),('مدير المدرسة','academics'),('مدير المدرسة','reports'),
 ('موظف مالي','fin_students'),('موظف مالي','expenses'),('موظف مالي','reports'),
 ('موظف تسجيل','students'),('موظف تسجيل','classes'),('موظف تسجيل','admissions'),('موظف تسجيل','attendance')
on conflict(role,perm) do nothing;

-- Keep server-side permission checks fail closed even if an older helper was permissive.
create or replace function public.my_role() returns text language sql stable security definer set search_path=public,pg_temp as
$$ select role from public.profiles where id=auth.uid() and active $$;
create or replace function public.has_perm(p text) returns boolean language sql stable security definer set search_path=public,pg_temp as
$$ select exists(select 1 from public.role_perms where role=public.my_role() and perm=p) $$;

-- Accept an application and create/link the student atomically.
create or replace function public.accept_admission(p_id uuid) returns uuid
language plpgsql security definer set search_path=public,pg_temp as $$
declare a public.admission_applications%rowtype; sid uuid;
begin
  if not public.has_perm('admissions') then raise exception 'غير مصرح بقبول الطلب'; end if;
  select * into a from public.admission_applications where id=p_id for update;
  if not found then raise exception 'طلب القبول غير موجود'; end if;
  if a.status <> 'pending' then raise exception 'تم اتخاذ إجراء على هذا الطلب مسبقًا'; end if;
  select id into sid from public.students where national_id=a.national_id;
  if sid is null then
    insert into public.students(full_name,national_id,guardian_phone,class_id)
    values(a.full_name,a.national_id,a.guardian_phone,a.desired_class_id) returning id into sid;
  end if;
  update public.admission_applications set status='accepted',student_id=sid,decided_by=auth.uid(),decided_at=now() where id=p_id;
  return sid;
end $$;

-- Save finance rows in one database transaction. A missing student is created once and linked;
-- a duplicate monthly row or invalid amount aborts the whole batch.
create or replace function public.import_finance_students(p_year text,p_month integer,p_records jsonb)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare item jsonb; sid uuid; nm text; nidv text; phonev text; duev numeric; paidv numeric; exmv text; exav numeric; notev text; saved integer:=0;
begin
  if not public.has_perm('fin_students') then raise exception 'غير مصرح بإدارة المالية الطلابية'; end if;
  if p_month is null or p_month < 1 or p_month > 12 then raise exception 'الشهر غير صالح؛ اختر شهرًا واحدًا من 1 إلى 12'; end if;
  if p_year is null or p_year !~ '^[0-9]{4}/[0-9]{4}$' then raise exception 'صيغة السنة غير صالحة'; end if;
  if p_records is null or jsonb_typeof(p_records) <> 'array' then raise exception 'صيغة الاستيراد غير صالحة'; end if;
  insert into public.fin_years(year) values(p_year) on conflict(year) do nothing;
  for item in select value from jsonb_array_elements(p_records) loop
    nm:=trim(coalesce(item->>'name','')); nidv:=trim(coalesce(item->>'nid','')); phonev:=trim(coalesce(item->>'phone',''));
    if nm='' or nidv='' then raise exception 'اسم الطالب ورقم الهوية مطلوبان'; end if;
    duev:=coalesce(nullif(item->>'due','')::numeric,0); paidv:=coalesce(nullif(item->>'paid','')::numeric,0);
    exmv:=coalesce(nullif(item->>'exm',''),''); exav:=coalesce(nullif(item->>'exa','')::numeric,0); notev:=coalesce(item->>'note','');
    if duev::text in ('NaN','Infinity','-Infinity') or paidv::text in ('NaN','Infinity','-Infinity') or exav::text in ('NaN','Infinity','-Infinity') then raise exception 'يجب أن تكون المبالغ أرقامًا منتهية'; end if;
    if duev<0 or paidv<0 or exav<0 then raise exception 'لا تقبل المبالغ السالبة'; end if;
    if exmv not in ('','part','full') then raise exception 'حالة الإعفاء غير صالحة'; end if;
    if exmv='' and exav<>0 then raise exception 'مبلغ الإعفاء يتطلب تحديد إعفاء جزئي'; end if;
    if exmv='part' and (exav<=0 or exav>=duev) then raise exception 'الإعفاء الجزئي يجب أن يكون أكبر من صفر وأقل من كامل المستحق'; end if;
    if exmv='full' and exav<>0 then raise exception 'الإعفاء الكامل لا يقبل مبلغ إعفاء جزئي'; end if;
    if exmv='full' and paidv>0 then raise exception 'لا يسجل مبلغ مدفوع لطالب معفى بالكامل'; end if;
    if exmv<>'full' and paidv>greatest(duev-exav,0) then raise exception 'المدفوع يزيد على المستحق بعد الإعفاء'; end if;
    if exists(select 1 from public.fin_students where year=p_year and month=p_month and nid=nidv and not voided) then
      raise exception 'رقم الهوية % مسجل مسبقًا في هذا الشهر',nidv;
    end if;
    select id into sid from public.students where national_id=nidv;
    if sid is null then
      insert into public.students(full_name,national_id,guardian_phone) values(nm,nidv,phonev)
      on conflict(national_id) do update set national_id=excluded.national_id returning id into sid;
    end if;
    insert into public.fin_students(year,month,student_id,name,nid,phone,due,paid,exm,exa,note)
    values(p_year,p_month,sid,nm,nidv,phonev,duev,paidv,exmv,exav,notev);
    saved:=saved+1;
  end loop;
  return jsonb_build_object('saved',saved,'year',p_year,'month',p_month);
end $$;

create or replace function public.record_student_fin_payment(p_fin_student_id bigint,p_amount numeric,p_date date,p_method text default '',p_receipt text default '',p_notes text default '')
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare r public.fin_students%rowtype; pid uuid;
begin
  if not public.has_perm('fin_students') then raise exception 'غير مصرح بتسجيل الدفعات'; end if;
  if p_amount<=0 then raise exception 'مبلغ الدفعة يجب أن يكون أكبر من صفر'; end if;
  select * into r from public.fin_students where id=p_fin_student_id and not voided for update;
  if not found then raise exception 'السجل المالي غير موجود'; end if;
  if r.exm='full' or r.paid+p_amount>greatest(r.due-r.exa,0) then raise exception 'الدفعة تتجاوز الرصيد المستحق'; end if;
  insert into public.student_fin_payments(fin_student_id,amount,payment_date,method,receipt_no,notes,recorded_by)
  values(p_fin_student_id,p_amount,coalesce(p_date,current_date),coalesce(p_method,''),coalesce(p_receipt,''),coalesce(p_notes,''),auth.uid()) returning id into pid;
  update public.fin_students set paid=paid+p_amount where id=p_fin_student_id;
  return pid;
end $$;

create or replace function public.record_expense_payment(p_expense_id bigint,p_amount numeric,p_date date,p_method text default '',p_receipt text default '',p_notes text default '')
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare r public.expenses%rowtype; pid uuid;
begin
  if not public.has_perm('expenses') then raise exception 'غير مصرح بتسجيل دفعات المصروفات'; end if;
  if p_amount<=0 then raise exception 'مبلغ الدفعة يجب أن يكون أكبر من صفر'; end if;
  select * into r from public.expenses where id=p_expense_id and not voided for update;
  if not found then raise exception 'سجل المصروف غير موجود'; end if;
  if coalesce((select sum((x->>'a')::numeric) from jsonb_array_elements(coalesce(r.pays,'[]'::jsonb)) x),0)+p_amount>r.due then raise exception 'الدفعة تتجاوز المتبقي'; end if;
  insert into public.expense_payments(expense_id,amount,payment_date,method,receipt_no,notes,recorded_by)
  values(p_expense_id,p_amount,coalesce(p_date,current_date),coalesce(p_method,''),coalesce(p_receipt,''),coalesce(p_notes,''),auth.uid()) returning id into pid;
  update public.expenses set pays=coalesce(pays,'[]'::jsonb)||jsonb_build_array(jsonb_build_object('d',coalesce(p_date,current_date),'a',p_amount,'m',coalesce(p_method,''),'ref',coalesce(p_receipt,''),'note',coalesce(p_notes,''))) where id=p_expense_id;
  return pid;
end $$;

-- Enforce well-formed, positive expense installments even when called outside the UI.
create or replace function public.chk_expense() returns trigger language plpgsql set search_path=public,pg_temp as $$
declare item jsonb; paid_sum numeric:=0; amount numeric;
begin
  if jsonb_typeof(coalesce(new.pays,'[]'::jsonb)) <> 'array' then raise exception 'صيغة الدفعات غير صالحة'; end if;
  for item in select value from jsonb_array_elements(coalesce(new.pays,'[]'::jsonb)) as parts(value) loop
    if jsonb_typeof(item)<>'object' or not(item ? 'a') or item->>'a' is null then raise exception 'بيانات إحدى الدفعات غير صالحة'; end if;
    begin amount:=(item->>'a')::numeric; exception when invalid_text_representation or numeric_value_out_of_range then raise exception 'مبلغ إحدى الدفعات غير صالح'; end;
    if amount<=0 or amount>9999999999.99 or scale(amount)>2 then raise exception 'يجب أن تكون الدفعات موجبة وبحد أقصى منزلتين عشريتين'; end if;
    paid_sum:=paid_sum+amount;
  end loop;
  if paid_sum>new.due then raise exception 'مجموع الدفعات يزيد على المستحق'; end if;
  return new;
end $$;

-- All changes to financial balances pass through permission-checked, row-locked RPCs.
create or replace function public.update_fin_student(p_fin_student_id bigint,p_due numeric,p_exm text,p_exa numeric,p_note text)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare r public.fin_students%rowtype; ex_value numeric;
begin
  if not public.has_perm('fin_students') then raise exception 'غير مصرح بتعديل المالية الطلابية'; end if;
  select * into r from public.fin_students where id=p_fin_student_id and not voided for update;
  if not found then raise exception 'السجل المالي غير موجود أو ملغى'; end if;
  if p_due is null or p_due::text in ('NaN','Infinity','-Infinity') or p_due<0 or p_exm is null or p_exm not in ('','part','full') or p_exa is null or p_exa::text in ('NaN','Infinity','-Infinity') or p_exa<0 then raise exception 'قيم مالية غير صالحة'; end if;
  ex_value:=case when p_exm='part' then p_exa else 0 end;
  if p_exm='part' and (ex_value<=0 or ex_value>=p_due) then raise exception 'الإعفاء الجزئي يجب أن يكون أكبر من صفر وأقل من كامل المستحق'; end if;
  if p_exm<>'part' and p_exa<>0 then raise exception 'مبلغ الإعفاء يتطلب تحديد إعفاء جزئي'; end if;
  if p_exm='full' and r.paid>0 then raise exception 'لا يمكن إعفاء سجل له دفعات قائمة بالكامل'; end if;
  if p_exm<>'full' and r.paid>greatest(p_due-ex_value,0) then raise exception 'المستحق الجديد أقل من المدفوع سابقًا'; end if;
  update public.fin_students set due=p_due,exm=p_exm,exa=ex_value,note=coalesce(p_note,'') where id=p_fin_student_id;
end $$;

create or replace function public.void_fin_student(p_fin_student_id bigint,p_reason text)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if not public.has_perm('fin_students') then raise exception 'غير مصرح بإلغاء السجل المالي'; end if;
  if length(trim(coalesce(p_reason,'')))=0 or length(p_reason)>1000 then raise exception 'سبب الإلغاء مطلوب (وبحد أقصى 1000 محرف)'; end if;
  update public.fin_students set voided=true,void_reason=trim(p_reason) where id=p_fin_student_id and not voided;
  if not found then raise exception 'السجل المالي غير موجود أو ملغى مسبقًا'; end if;
end $$;

create or replace function public.create_expense(p_cat text,p_year text,p_month integer,p_title text,p_who text,p_employee_id uuid,p_qty numeric,p_unit numeric,p_due numeric,p_note text,p_date date,p_details jsonb)
returns bigint language plpgsql security definer set search_path=public,pg_temp as $$
declare expense_id bigint; due_value numeric; material_value numeric; labor_value numeric; details_value jsonb:=coalesce(p_details,'{}'::jsonb);
begin
  if not public.has_perm('expenses') then raise exception 'غير مصرح بإضافة المصروفات'; end if;
  if p_cat not in ('sal','hos','mnt','rent','pty','prn','net') or p_year !~ '^[0-9]{4}/[0-9]{4}$' or p_month not between 1 and 12 then raise exception 'التصنيف أو الفترة غير صالحة'; end if;
  if length(trim(coalesce(p_title,'')))=0 or p_due is null or p_due<0 then raise exception 'البيان والمبلغ المستحق مطلوبان'; end if;
  if jsonb_typeof(details_value)<>'object' then raise exception 'تفاصيل المصروف غير صالحة'; end if;
  if (p_qty is null)<>(p_unit is null) or coalesce(p_qty,0)<0 or coalesce(p_unit,0)<0 then raise exception 'الكمية وسعر الوحدة يجب أن يكونا زوجًا صالحًا'; end if;
  due_value:=p_due;
  if p_cat='mnt' and (details_value ? 'materials_cost' or details_value ? 'labor_cost') then
    material_value:=coalesce(nullif(details_value->>'materials_cost','')::numeric,0); labor_value:=coalesce(nullif(details_value->>'labor_cost','')::numeric,0);
    if material_value<0 or labor_value<0 then raise exception 'تكاليف الصيانة لا تقبل القيم السالبة'; end if;
    due_value:=material_value+labor_value;
  elsif p_qty is not null then due_value:=p_qty*p_unit;
  end if;
  insert into public.fin_years(year) values(p_year) on conflict(year) do nothing;
  insert into public.expenses(cat,year,month,title,who,employee_id,qty,unit,due,pays,note,d,details)
  values(p_cat,p_year,p_month,trim(p_title),coalesce(p_who,''),p_employee_id,p_qty,p_unit,due_value,'[]'::jsonb,coalesce(p_note,''),p_date,details_value)
  returning id into expense_id;
  return expense_id;
end $$;

create or replace function public.update_expense(p_expense_id bigint,p_cat text,p_title text,p_who text,p_employee_id uuid,p_qty numeric,p_unit numeric,p_due numeric,p_note text,p_date date,p_details jsonb)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare r public.expenses%rowtype; due_value numeric; material_value numeric; labor_value numeric; paid_value numeric; details_value jsonb:=coalesce(p_details,'{}'::jsonb);
begin
  if not public.has_perm('expenses') then raise exception 'غير مصرح بتعديل المصروفات'; end if;
  select * into r from public.expenses where id=p_expense_id and not voided for update;
  if not found then raise exception 'سجل المصروف غير موجود أو ملغى'; end if;
  if p_cat not in ('sal','hos','mnt','rent','pty','prn','net') or length(trim(coalesce(p_title,'')))=0 or p_due is null or p_due<0 then raise exception 'التصنيف أو البيان أو المبلغ غير صالح'; end if;
  if jsonb_typeof(details_value)<>'object' or (p_qty is null)<>(p_unit is null) or coalesce(p_qty,0)<0 or coalesce(p_unit,0)<0 then raise exception 'الكمية أو الوحدة أو التفاصيل غير صالحة'; end if;
  due_value:=p_due;
  if p_cat='mnt' and (details_value ? 'materials_cost' or details_value ? 'labor_cost') then
    material_value:=coalesce(nullif(details_value->>'materials_cost','')::numeric,0); labor_value:=coalesce(nullif(details_value->>'labor_cost','')::numeric,0);
    if material_value<0 or labor_value<0 then raise exception 'تكاليف الصيانة لا تقبل القيم السالبة'; end if;
    due_value:=material_value+labor_value;
  elsif p_qty is not null then due_value:=p_qty*p_unit;
  end if;
  select coalesce(sum((item->>'a')::numeric),0) into paid_value from jsonb_array_elements(coalesce(r.pays,'[]'::jsonb)) as parts(item);
  if due_value<paid_value then raise exception 'المستحق الجديد أقل من الدفعات المسجلة'; end if;
  update public.expenses set cat=p_cat,title=trim(p_title),who=coalesce(p_who,''),employee_id=p_employee_id,qty=p_qty,unit=p_unit,due=due_value,note=coalesce(p_note,''),d=p_date,details=details_value where id=p_expense_id;
end $$;

create or replace function public.void_expense(p_expense_id bigint,p_reason text)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if not public.has_perm('expenses') then raise exception 'غير مصرح بإلغاء المصروف'; end if;
  if length(trim(coalesce(p_reason,'')))=0 or length(p_reason)>1000 then raise exception 'سبب الإلغاء مطلوب (وبحد أقصى 1000 محرف)'; end if;
  update public.expenses set voided=true,void_reason=trim(p_reason) where id=p_expense_id and not voided;
  if not found then raise exception 'سجل المصروف غير موجود أو ملغى مسبقًا'; end if;
end $$;

-- Keep each payment event in the append-only audit log, not just the changed balance.
drop trigger if exists t_audit_student_payment on public.student_fin_payments;
create trigger t_audit_student_payment after insert on public.student_fin_payments for each row execute function public.audit();
drop trigger if exists t_audit_expense_payment on public.expense_payments;
create trigger t_audit_expense_payment after insert on public.expense_payments for each row execute function public.audit();

-- Use only additive updates and soft cancellation; no physical delete policies are created.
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

drop policy if exists school_classes_sel on public.school_classes;
create policy school_classes_sel on public.school_classes for select to authenticated using (public.has_perm('classes') or public.has_perm('students') or public.has_perm('fin_students') or public.has_perm('academics'));
drop policy if exists school_classes_write on public.school_classes;
drop policy if exists school_classes_write_ins on public.school_classes;
drop policy if exists school_classes_write_upd on public.school_classes;
create policy school_classes_write_ins on public.school_classes for insert to authenticated with check (public.has_perm('classes'));
create policy school_classes_write_upd on public.school_classes for update to authenticated using (public.has_perm('classes')) with check (public.has_perm('classes'));
drop policy if exists students_sel on public.students;
create policy students_sel on public.students for select to authenticated using (public.has_perm('students') or public.has_perm('fin_students') or public.has_perm('attendance') or public.has_perm('academics') or public.has_perm('reports'));
drop policy if exists students_write on public.students;
create policy students_write on public.students for insert to authenticated with check (public.has_perm('students'));
drop policy if exists students_update on public.students;
create policy students_update on public.students for update to authenticated using (public.has_perm('students')) with check (public.has_perm('students'));
drop policy if exists employees_sel on public.employees;
create policy employees_sel on public.employees for select to authenticated using (public.has_perm('staff') or public.has_perm('expenses') or public.has_perm('academics') or public.has_perm('reports'));
drop policy if exists employees_write on public.employees;
drop policy if exists employees_write_ins on public.employees;
drop policy if exists employees_write_upd on public.employees;
create policy employees_write_ins on public.employees for insert to authenticated with check (public.has_perm('staff'));
create policy employees_write_upd on public.employees for update to authenticated using (public.has_perm('staff')) with check (public.has_perm('staff'));
drop policy if exists admissions_sel on public.admission_applications;
create policy admissions_sel on public.admission_applications for select to authenticated using (public.has_perm('admissions') or public.has_perm('reports'));
drop policy if exists admissions_write on public.admission_applications;
create policy admissions_write on public.admission_applications for insert to authenticated with check (public.has_perm('admissions'));
drop policy if exists admissions_update on public.admission_applications;
create policy admissions_update on public.admission_applications for update to authenticated using (public.has_perm('admissions')) with check (public.has_perm('admissions'));
drop policy if exists subjects_sel on public.school_subjects;
create policy subjects_sel on public.school_subjects for select to authenticated using (public.has_perm('academics') or public.has_perm('classes'));
drop policy if exists subjects_write on public.school_subjects;
drop policy if exists subjects_write_ins on public.school_subjects;
drop policy if exists subjects_write_upd on public.school_subjects;
create policy subjects_write_ins on public.school_subjects for insert to authenticated with check (public.has_perm('academics'));
create policy subjects_write_upd on public.school_subjects for update to authenticated using (public.has_perm('academics')) with check (public.has_perm('academics'));
drop policy if exists attendance_sel on public.attendance_records;
create policy attendance_sel on public.attendance_records for select to authenticated using (public.has_perm('attendance') or public.has_perm('reports'));
drop policy if exists attendance_write on public.attendance_records;
drop policy if exists attendance_write_ins on public.attendance_records;
drop policy if exists attendance_write_upd on public.attendance_records;
create policy attendance_write_ins on public.attendance_records for insert to authenticated with check (public.has_perm('attendance'));
create policy attendance_write_upd on public.attendance_records for update to authenticated using (public.has_perm('attendance')) with check (public.has_perm('attendance'));
drop policy if exists behavior_sel on public.behavior_records;
create policy behavior_sel on public.behavior_records for select to authenticated using (public.has_perm('attendance') or public.has_perm('reports'));
drop policy if exists behavior_write on public.behavior_records;
drop policy if exists behavior_write_ins on public.behavior_records;
drop policy if exists behavior_write_upd on public.behavior_records;
create policy behavior_write_ins on public.behavior_records for insert to authenticated with check (public.has_perm('attendance'));
create policy behavior_write_upd on public.behavior_records for update to authenticated using (public.has_perm('attendance')) with check (public.has_perm('attendance'));
drop policy if exists grades_sel on public.student_grades;
create policy grades_sel on public.student_grades for select to authenticated using (public.has_perm('academics') or public.has_perm('reports'));
drop policy if exists grades_write on public.student_grades;
drop policy if exists grades_write_ins on public.student_grades;
drop policy if exists grades_write_upd on public.student_grades;
create policy grades_write_ins on public.student_grades for insert to authenticated with check (public.has_perm('academics'));
create policy grades_write_upd on public.student_grades for update to authenticated using (public.has_perm('academics')) with check (public.has_perm('academics'));
drop policy if exists timetable_sel on public.class_timetable;
create policy timetable_sel on public.class_timetable for select to authenticated using (public.has_perm('academics') or public.has_perm('classes'));
drop policy if exists timetable_write on public.class_timetable;
drop policy if exists timetable_write_ins on public.class_timetable;
drop policy if exists timetable_write_upd on public.class_timetable;
create policy timetable_write_ins on public.class_timetable for insert to authenticated with check (public.has_perm('academics'));
create policy timetable_write_upd on public.class_timetable for update to authenticated using (public.has_perm('academics')) with check (public.has_perm('academics'));
drop policy if exists promotions_sel on public.student_promotions;
create policy promotions_sel on public.student_promotions for select to authenticated using (public.has_perm('students') or public.has_perm('reports'));
drop policy if exists promotions_write on public.student_promotions;
create policy promotions_write on public.student_promotions for insert to authenticated with check (public.has_perm('students'));
drop policy if exists student_fin_payments_sel on public.student_fin_payments;
create policy student_fin_payments_sel on public.student_fin_payments for select to authenticated using (public.has_perm('fin_students') or public.has_perm('reports'));
drop policy if exists expense_payments_sel on public.expense_payments;
create policy expense_payments_sel on public.expense_payments for select to authenticated using (public.has_perm('expenses') or public.has_perm('reports'));

-- Least privilege: finance mutations only run in permission-checked RPCs; financial ledgers are read-only to clients.
grant select,insert,update on public.school_classes,public.students,public.employees,public.admission_applications,
 public.school_subjects,public.attendance_records,public.behavior_records,public.student_grades,public.class_timetable,public.student_promotions,
 public.profiles,public.role_perms to authenticated;
grant select,insert on public.fin_years to authenticated;
grant select on public.fin_students,public.expenses,public.student_fin_payments,public.expense_payments,public.audit_log to authenticated;
grant insert,update on public.admission_applications to authenticated;
grant insert on public.student_promotions to authenticated;
revoke insert,update,delete on public.fin_students,public.expenses,public.student_fin_payments,public.expense_payments from public,anon,authenticated;
revoke delete on public.school_classes,public.students,public.employees,public.admission_applications,public.school_subjects,public.attendance_records,public.behavior_records,public.student_grades,public.class_timetable,public.student_promotions,public.profiles,public.audit_log from public,anon,authenticated;
revoke update,delete on public.fin_years from public,anon,authenticated;
revoke insert,update,delete on public.audit_log from public,anon,authenticated;
revoke all on sequence public.fin_students_id_seq,public.expenses_id_seq from public,anon,authenticated;
grant delete on public.role_perms to authenticated;
grant execute on function public.accept_admission(uuid) to authenticated;
grant execute on function public.import_finance_students(text,integer,jsonb) to authenticated;
grant execute on function public.record_student_fin_payment(bigint,numeric,date,text,text,text) to authenticated;
grant execute on function public.record_expense_payment(bigint,numeric,date,text,text,text) to authenticated;
grant execute on function public.update_fin_student(bigint,numeric,text,numeric,text) to authenticated;
grant execute on function public.void_fin_student(bigint,text) to authenticated;
grant execute on function public.create_expense(text,text,integer,text,text,uuid,numeric,numeric,numeric,text,date,jsonb) to authenticated;
grant execute on function public.update_expense(bigint,text,text,text,uuid,numeric,numeric,numeric,text,date,jsonb) to authenticated;
grant execute on function public.void_expense(bigint,text) to authenticated;
revoke all on function public.update_fin_student(bigint,numeric,text,numeric,text) from public,anon;
revoke all on function public.void_fin_student(bigint,text) from public,anon;
revoke all on function public.create_expense(text,text,integer,text,text,uuid,numeric,numeric,numeric,text,date,jsonb) from public,anon;
revoke all on function public.update_expense(bigint,text,text,text,uuid,numeric,numeric,numeric,text,date,jsonb) from public,anon;
revoke all on function public.void_expense(bigint,text) from public,anon;

-- Atomic class promotion with immutable history rows; retries only affect students still in source class.
create or replace function public.promote_class_students(p_from_class_id uuid,p_to_class_id uuid,p_school_year text)
returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare moved integer:=0; row_student record;
begin
  if not public.has_perm('students') then raise exception 'غير مصرح بترفيع الطلاب'; end if;
  if p_from_class_id=p_to_class_id then raise exception 'يجب اختيار صفين مختلفين'; end if;
  if not exists(select 1 from public.school_classes where id=p_from_class_id and active) then raise exception 'الصف المصدر غير موجود أو غير نشط'; end if;
  if not exists(select 1 from public.school_classes where id=p_to_class_id and active) then raise exception 'الصف الهدف غير موجود أو غير نشط'; end if;
  for row_student in select id from public.students where class_id=p_from_class_id and status='enrolled' for update loop
    insert into public.student_promotions(student_id,from_class_id,to_class_id,school_year,action,acted_by)
    values(row_student.id,p_from_class_id,p_to_class_id,p_school_year,'promoted',auth.uid());
    update public.students set class_id=p_to_class_id,updated_at=now() where id=row_student.id;
    moved:=moved+1;
  end loop;
  return moved;
end $$;
grant execute on function public.promote_class_students(uuid,uuid,text) to authenticated;

commit;
