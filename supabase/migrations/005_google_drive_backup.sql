-- Google Drive personal-account backup integration.
-- Additive only: creates integration metadata tables; does not alter or delete school records.
-- The application reads these tables with the server-side Supabase service role only.

create table if not exists public.school_drive_connection (
  id integer primary key default 1 check (id = 1),
  google_email text not null,
  encrypted_refresh_token text not null,
  folder_id text not null,
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.school_backup_oauth_states (
  state_hash text primary key,
  requested_by uuid not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table if not exists public.school_backup_runs (
  id uuid primary key default gen_random_uuid(),
  requested_by uuid not null,
  status text not null default 'queued' check (status in ('queued', 'running', 'completed', 'failed')),
  stage text not null default 'في قائمة الانتظار',
  progress_percent integer not null default 0 check (progress_percent between 0 and 100),
  tables_total integer not null default 0,
  tables_completed integer not null default 0,
  rows_total bigint not null default 0,
  storage_buckets_total integer not null default 0,
  storage_objects_total bigint not null default 0,
  file_name text,
  drive_file_id text,
  web_view_link text,
  archive_bytes bigint,
  archive_sha256 text,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);

create index if not exists school_backup_runs_created_at_idx
  on public.school_backup_runs (created_at desc);
create index if not exists school_backup_runs_status_idx
  on public.school_backup_runs (status);
create index if not exists school_backup_oauth_states_expires_at_idx
  on public.school_backup_oauth_states (expires_at);

alter table public.school_drive_connection enable row level security;
alter table public.school_backup_oauth_states enable row level security;
alter table public.school_backup_runs enable row level security;

revoke all on table public.school_drive_connection from public, anon, authenticated;
revoke all on table public.school_backup_oauth_states from public, anon, authenticated;
revoke all on table public.school_backup_runs from public, anon, authenticated;
grant all on table public.school_drive_connection to service_role;
grant all on table public.school_backup_oauth_states to service_role;
grant all on table public.school_backup_runs to service_role;

comment on table public.school_drive_connection is
  'Server-only Google Drive OAuth connection; encrypted refresh token, never exposed to browser roles.';
comment on table public.school_backup_oauth_states is
  'Short-lived one-time OAuth state hashes; service-role access only.';
comment on table public.school_backup_runs is
  'Server-managed metadata and progress for manually requested Google Drive backups; contains no backup payload.';
