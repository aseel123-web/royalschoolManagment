-- المدرسة الملكية: مخطط الإدارة المالية + الصلاحيات (Supabase / PostgreSQL)
-- يُنفَّذ مرة واحدة من SQL Editor. لا يمس أي جدول موجود.
create table public.profiles(
  id uuid primary key references auth.users on delete cascade,
  full_name text,
  role text not null default 'موظف تسجيل' check (role in ('المدير العام','مدير المدرسة','موظف مالي','موظف تسجيل')),
  active boolean not null default false,
  created_at timestamptz not null default now());
create table public.role_perms(role text not null, perm text not null, primary key(role,perm));
insert into public.role_perms values
 ('المدير العام','fin_students'),('المدير العام','expenses'),('المدير العام','reports'),('المدير العام','users'),
 ('موظف مالي','fin_students');
create table public.fin_years(year text primary key check (year ~ '^\d{4}/\d{4}$'));
create table public.fin_students(
  id bigint primary key, year text not null references public.fin_years, month int not null check (month between 1 and 12),
  name text not null check (length(trim(name))>0), nid text not null default '', phone text not null default '',
  due numeric(12,2) not null check (due>=0), paid numeric(12,2) not null default 0 check (paid>=0),
  exm text not null default '' check (exm in ('','part','full')), exa numeric(12,2) not null default 0 check (exa>=0),
  note text not null default '', voided boolean not null default false, void_reason text,
  created_by uuid default auth.uid(), created_at timestamptz not null default now());
create unique index fin_students_uq on public.fin_students(year,month,nid) where nid<>'' and not voided;
create table public.expenses(
  id bigint primary key, cat text not null check (cat in ('sal','hos','mnt','rent','pty','prn','net')),
  year text not null references public.fin_years, month int not null check (month between 1 and 12),
  title text not null check (length(trim(title))>0), who text not null default '',
  qty numeric, unit numeric, due numeric(12,2) not null check (due>=0), pays jsonb not null default '[]',
  note text not null default '', d date, voided boolean not null default false, void_reason text,
  created_by uuid default auth.uid(), created_at timestamptz not null default now());
create table public.audit_log(
  id bigint generated always as identity primary key, ts timestamptz not null default now(),
  user_id uuid, role text, action text, detail jsonb);

-- دوال الصلاحيات (security definer حتى لا تتجاوز RLS ذاتها)
create function public.my_role() returns text language sql stable security definer set search_path=public as
$$ select role from profiles where id=auth.uid() and active $$;
create function public.has_perm(p text) returns boolean language sql stable security definer set search_path=public as
$$ select exists(select 1 from role_perms where role=my_role() and perm=p) $$;

-- حساب جديد = غير مفعّل وبأدنى دور حتى يفعّله المدير العام
create function public.on_new_user() returns trigger language plpgsql security definer set search_path=public as
$$ begin insert into profiles(id,full_name) values(new.id,coalesce(new.raw_user_meta_data->>'full_name',new.email)); return new; end $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.on_new_user();

-- قواعد المبالغ على الخادم (لا تعتمد على الواجهة)
create function public.chk_student() returns trigger language plpgsql as $$
begin
  if new.exm='part' and new.exa>new.due then raise exception 'الإعفاء أكبر من المستحق'; end if;
  if new.exm='full' and new.paid>0 then raise exception 'لا يُسجَّل مدفوع على معفى بالكامل'; end if;
  if new.exm<>'full' and new.paid>greatest(new.due-new.exa,0) then raise exception 'المدفوع يزيد على المستحق بعد الإعفاء'; end if;
  return new; end $$;
create trigger t_chk_student before insert or update on public.fin_students for each row execute function public.chk_student();
create function public.chk_expense() returns trigger language plpgsql as $$
declare s numeric;
begin
  select coalesce(sum((p->>'a')::numeric),0) into s from jsonb_array_elements(new.pays) p;
  if s>new.due then raise exception 'مجموع الدفعات يزيد على المستحق'; end if;
  return new; end $$;
create trigger t_chk_expense before insert or update on public.expenses for each row execute function public.chk_expense();

-- سجل تدقيق تلقائي لا يمكن تعديله ولا حذفه من التطبيق
create function public.audit() returns trigger language plpgsql security definer set search_path=public as $$
begin
  insert into audit_log(user_id,role,action,detail) values(auth.uid(),my_role(),tg_table_name||' '||tg_op,
    jsonb_build_object('old',case when tg_op='UPDATE' then to_jsonb(old) end,'new',to_jsonb(new)));
  return new; end $$;
create trigger t_audit_s after insert or update on public.fin_students for each row execute function public.audit();
create trigger t_audit_e after insert or update on public.expenses for each row execute function public.audit();

-- RLS: مفعّلة على كل الجداول، ولا توجد أي سياسة حذف
alter table public.profiles enable row level security;
alter table public.role_perms enable row level security;
alter table public.fin_years enable row level security;
alter table public.fin_students enable row level security;
alter table public.expenses enable row level security;
alter table public.audit_log enable row level security;
create policy p_sel on public.profiles for select using (id=auth.uid() or has_perm('users'));
create policy p_upd on public.profiles for update using (has_perm('users')) with check (has_perm('users'));
create policy rp_sel on public.role_perms for select using (role=my_role() or has_perm('users'));
create policy rp_all on public.role_perms for all using (has_perm('users')) with check (has_perm('users'));
create policy y_sel on public.fin_years for select using (has_perm('fin_students') or has_perm('expenses') or has_perm('reports'));
create policy y_ins on public.fin_years for insert with check (has_perm('fin_students') or has_perm('expenses'));
create policy s_sel on public.fin_students for select using (has_perm('fin_students') or has_perm('reports'));
create policy s_ins on public.fin_students for insert with check (has_perm('fin_students'));
create policy s_upd on public.fin_students for update using (has_perm('fin_students')) with check (has_perm('fin_students'));
create policy e_sel on public.expenses for select using (has_perm('expenses') or has_perm('reports'));
create policy e_ins on public.expenses for insert with check (has_perm('expenses'));
create policy e_upd on public.expenses for update using (has_perm('expenses')) with check (has_perm('expenses'));
create policy a_sel on public.audit_log for select using (has_perm('reports'));
revoke insert,update,delete on public.audit_log from anon,authenticated;
revoke all on all tables in schema public from anon;
