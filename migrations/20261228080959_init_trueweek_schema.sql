-- TrueWeek — Initial PostgreSQL 17 Schema Migration (Amplify Gen 3)
-- Source of truth: docs/architecture/data-model.md
-- Security rules:
--   * Every owner column is TEXT referencing auth."user"(id) (auth.uid() returns text).
--   * Row Level Security is enabled on every public table with owner-only policies
--     using (select auth.uid()) = user_id (evaluated once per statement).
--   * Composite foreign keys (id, user_id) prevent cross-user row references.
--   * Grants expose tables only to `authenticated` (never `anon` writes).
--   * Multi-week-ready via Monday-anchored `week_start_date` columns.

-- ---------------------------------------------------------------------------
-- 1. User Availability Settings & Protected Breaks
-- ---------------------------------------------------------------------------

create table public.availability_settings (
  id                          uuid primary key default gen_random_uuid(),
  user_id                     text not null default auth.uid() references auth."user"(id) on delete cascade,
  timezone                    text not null check (btrim(timezone) <> ''),
  daily_windows               jsonb not null check (jsonb_typeof(daily_windows) = 'array' and jsonb_array_length(daily_windows) = 7),
  default_break_minutes       integer not null default 15 check (default_break_minutes >= 0),
  max_weekly_activity_minutes integer not null check (max_weekly_activity_minutes between 0 and 10080),
  late_evening_start_minute   integer not null default 1260 check (late_evening_start_minute between 0 and 1440),
  protected_breaks            jsonb not null default '[]'::jsonb check (jsonb_typeof(protected_breaks) = 'array'),
  updated_at                  timestamptz not null default now(),
  constraint availability_settings_user_unique unique (user_id)
);

alter table public.availability_settings enable row level security;

create policy "availability_settings_select_own" on public.availability_settings
  for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "availability_settings_insert_own" on public.availability_settings
  for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy "availability_settings_update_own" on public.availability_settings
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy "availability_settings_delete_own" on public.availability_settings
  for delete to authenticated
  using ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.availability_settings to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Fixed Commitments (Never Moved Automatically; Overnight Linked Pairs)
-- ---------------------------------------------------------------------------

create table public.fixed_commitments (
  id                    uuid primary key default gen_random_uuid(),
  user_id               text not null default auth.uid() references auth."user"(id) on delete cascade,
  title                 text not null check (btrim(title) <> ''),
  type                  text not null check (
    type in ('lecture', 'lab', 'seminar', 'exam', 'work_shift', 'appointment', 'commute', 'other')
  ),
  location              text,
  recurrence            jsonb not null check (jsonb_typeof(recurrence) = 'object'),
  start_minute          integer not null check (start_minute between 0 and 1439),
  end_minute            integer not null check (end_minute between 1 and 1440),
  buffer_before_minutes integer not null default 0 check (buffer_before_minutes >= 0),
  buffer_after_minutes  integer not null default 0 check (buffer_after_minutes >= 0),
  linked_occurrence_id  uuid,
  overnight_segment     smallint check (overnight_segment in (1, 2)),
  source                text not null default 'manual' check (source in ('manual', 'timetable_import')),
  confirmed             boolean not null default true,
  is_locked             boolean not null default true check (is_locked = true),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint fixed_commitments_time_order check (end_minute > start_minute),
  constraint fixed_commitments_overnight_pair check (
    (linked_occurrence_id is null and overnight_segment is null)
    or (linked_occurrence_id is not null and overnight_segment is not null)
  ),
  constraint fixed_commitments_overnight_boundary check (
    overnight_segment is null
    or (overnight_segment = 1 and end_minute = 1440)
    or (overnight_segment = 2 and start_minute = 0)
  )
);

create index fixed_commitments_user_idx on public.fixed_commitments (user_id);
create unique index fixed_commitments_overnight_unique_idx
  on public.fixed_commitments (user_id, linked_occurrence_id, overnight_segment)
  where linked_occurrence_id is not null;

alter table public.fixed_commitments enable row level security;

create policy "fixed_commitments_select_own" on public.fixed_commitments
  for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "fixed_commitments_insert_own" on public.fixed_commitments
  for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy "fixed_commitments_update_own" on public.fixed_commitments
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy "fixed_commitments_delete_own" on public.fixed_commitments
  for delete to authenticated
  using ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.fixed_commitments to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Activities, Goals, Targets & Preferences (Discipline-Agnostic)
-- ---------------------------------------------------------------------------

create table public.activities (
  id                uuid primary key default gen_random_uuid(),
  user_id           text not null default auth.uid() references auth."user"(id) on delete cascade,
  title             text not null check (btrim(title) <> ''),
  category          text not null check (
    category in ('coursework', 'assignment', 'project', 'internship', 'club', 'sport', 'hobby', 'personal', 'other')
  ),
  description       text,
  priority          smallint not null check (priority between 1 and 5),
  is_deadline_based boolean not null default false,
  start_date        date not null,
  due_date          date,
  due_minute        integer check (due_minute between 0 and 1440),
  target            jsonb not null check (jsonb_typeof(target) = 'object'),
  preferences       jsonb not null check (jsonb_typeof(preferences) = 'object'),
  status            text not null default 'active' check (
    status in ('active', 'paused', 'completed', 'archived')
  ),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint activities_deadline_required check (not is_deadline_based or due_date is not null),
  constraint activities_date_order check (due_date is null or due_date >= start_date),
  constraint activities_id_user_unique unique (id, user_id)
);

create index activities_user_status_idx on public.activities (user_id, status);

alter table public.activities enable row level security;

create policy "activities_select_own" on public.activities
  for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "activities_insert_own" on public.activities
  for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy "activities_update_own" on public.activities
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy "activities_delete_own" on public.activities
  for delete to authenticated
  using ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.activities to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Activity Progress & Carry-In Prior Totals (Multi-Week-Ready)
-- ---------------------------------------------------------------------------

create table public.activity_progress (
  id                uuid primary key default gen_random_uuid(),
  user_id           text not null default auth.uid() references auth."user"(id) on delete cascade,
  activity_id       uuid not null,
  week_start_date   date not null check (extract(isodow from week_start_date) = 1),
  completed_by_date jsonb not null default '{}'::jsonb check (jsonb_typeof(completed_by_date) = 'object'),
  completed_minutes integer not null default 0 check (completed_minutes >= 0),
  completed_units   numeric not null default 0 check (completed_units >= 0),
  missed_minutes    integer not null default 0 check (missed_minutes >= 0),
  updated_at        timestamptz not null default now(),
  constraint activity_progress_unique unique (user_id, activity_id, week_start_date),
  constraint activity_progress_activity_fk foreign key (activity_id, user_id)
    references public.activities (id, user_id) on delete cascade
);

create index activity_progress_activity_user_idx
  on public.activity_progress (activity_id, user_id);
create index activity_progress_user_week_idx
  on public.activity_progress (user_id, week_start_date);

alter table public.activity_progress enable row level security;

create policy "activity_progress_select_own" on public.activity_progress
  for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "activity_progress_insert_own" on public.activity_progress
  for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy "activity_progress_update_own" on public.activity_progress
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy "activity_progress_delete_own" on public.activity_progress
  for delete to authenticated
  using ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.activity_progress to authenticated;

create table public.prior_progress_totals (
  id                      uuid primary key default gen_random_uuid(),
  user_id                 text not null default auth.uid() references auth."user"(id) on delete cascade,
  activity_id             uuid not null,
  week_start_date         date not null check (extract(isodow from week_start_date) = 1),
  prior_completed_minutes integer not null default 0 check (prior_completed_minutes >= 0),
  prior_completed_units   numeric not null default 0 check (prior_completed_units >= 0),
  updated_at              timestamptz not null default now(),
  constraint prior_progress_totals_unique unique (user_id, activity_id, week_start_date),
  constraint prior_progress_totals_activity_fk foreign key (activity_id, user_id)
    references public.activities (id, user_id) on delete cascade
);

create index prior_progress_totals_activity_user_idx
  on public.prior_progress_totals (activity_id, user_id);

alter table public.prior_progress_totals enable row level security;

create policy "prior_progress_totals_select_own" on public.prior_progress_totals
  for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "prior_progress_totals_insert_own" on public.prior_progress_totals
  for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy "prior_progress_totals_update_own" on public.prior_progress_totals
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy "prior_progress_totals_delete_own" on public.prior_progress_totals
  for delete to authenticated
  using ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.prior_progress_totals to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Week Workspaces (Per-Week Cutoff, Pre-Rescue Cutoff, Temp Blocks)
-- ---------------------------------------------------------------------------

create table public.week_workspaces (
  id                          uuid primary key default gen_random_uuid(),
  user_id                     text not null default auth.uid() references auth."user"(id) on delete cascade,
  week_start_date             date not null check (extract(isodow from week_start_date) = 1),
  cutoff                      jsonb check (cutoff is null or jsonb_typeof(cutoff) = 'object'),
  pre_rescue_cutoff           jsonb check (pre_rescue_cutoff is null or jsonb_typeof(pre_rescue_cutoff) = 'object'),
  temporary_blocked_intervals jsonb not null default '[]'::jsonb check (jsonb_typeof(temporary_blocked_intervals) = 'array'),
  needs_recalculation         boolean not null default true,
  updated_at                  timestamptz not null default now(),
  constraint week_workspaces_user_week_unique unique (user_id, week_start_date)
);

alter table public.week_workspaces enable row level security;

create policy "week_workspaces_select_own" on public.week_workspaces
  for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "week_workspaces_insert_own" on public.week_workspaces
  for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy "week_workspaces_update_own" on public.week_workspaces
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy "week_workspaces_delete_own" on public.week_workspaces
  for delete to authenticated
  using ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.week_workspaces to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Weekly Schedules (Versioned Snapshots with Optimistic Concurrency)
-- ---------------------------------------------------------------------------

create table public.weekly_schedules (
  id                      uuid primary key default gen_random_uuid(),
  user_id                 text not null default auth.uid() references auth."user"(id) on delete cascade,
  week_start_date         date not null check (extract(isodow from week_start_date) = 1),
  timezone                text not null check (btrim(timezone) <> ''),
  version                 integer not null default 1 check (version >= 1),
  constraints_fingerprint text not null check (constraints_fingerprint ~ '^sha256:[0-9a-f]{64}$'),
  sessions                jsonb not null default '[]'::jsonb check (jsonb_typeof(sessions) = 'array'),
  free_slots              jsonb not null default '[]'::jsonb check (jsonb_typeof(free_slots) = 'array'),
  activity_summaries      jsonb not null default '[]'::jsonb check (jsonb_typeof(activity_summaries) = 'array'),
  shortfalls              jsonb not null default '[]'::jsonb check (jsonb_typeof(shortfalls) = 'array'),
  summary                 jsonb not null check (jsonb_typeof(summary) = 'object'),
  generated_at            timestamptz not null default now(),
  generated_by            text not null check (
    generated_by in ('initial_plan', 'recalculate', 'week_rescue', 'manual_edit', 'undo', 'redo')
  ),
  restored_from_version   integer check (restored_from_version is null or restored_from_version >= 1),
  constraint weekly_schedules_user_week_unique unique (user_id, week_start_date),
  constraint weekly_schedules_id_user_unique unique (id, user_id)
);

alter table public.weekly_schedules enable row level security;

create policy "weekly_schedules_select_own" on public.weekly_schedules
  for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "weekly_schedules_insert_own" on public.weekly_schedules
  for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy "weekly_schedules_update_own" on public.weekly_schedules
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy "weekly_schedules_delete_own" on public.weekly_schedules
  for delete to authenticated
  using ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.weekly_schedules to authenticated;

-- ---------------------------------------------------------------------------
-- 7. Week Rescue Events (Recovery Cost, Trade-Offs & Active Blocked Windows)
-- ---------------------------------------------------------------------------

create table public.week_rescue_events (
  id                      uuid primary key default gen_random_uuid(),
  user_id                 text not null default auth.uid() references auth."user"(id) on delete cascade,
  week_start_date         date not null check (extract(isodow from week_start_date) = 1),
  trigger_type            text not null check (
    trigger_type in (
      'missed_session',
      'new_deadline',
      'deadline_moved_earlier',
      'unplanned_commitment',
      'reduced_availability',
      'workload_increased',
      'manual_rescue'
    )
  ),
  trigger_summary         text not null check (btrim(trigger_summary) <> ''),
  effective_date          date not null,
  effective_minute        integer not null check (effective_minute between 0 and 1440),
  affected_activity_ids   jsonb not null default '[]'::jsonb check (jsonb_typeof(affected_activity_ids) = 'array'),
  blocked_window          jsonb check (blocked_window is null or jsonb_typeof(blocked_window) = 'object'),
  source_schedule_version integer not null check (source_schedule_version >= 1),
  options                 jsonb not null default '[]'::jsonb check (jsonb_typeof(options) = 'array'),
  status                  text not null default 'pending' check (
    status in ('pending', 'applied', 'dismissed', 'reverted')
  ),
  applied_option_id       text,
  created_at              timestamptz not null default now(),
  resolved_at             timestamptz,
  constraint week_rescue_events_id_user_unique unique (id, user_id)
);

create index week_rescue_events_user_week_status_idx
  on public.week_rescue_events (user_id, week_start_date, status);

alter table public.week_rescue_events enable row level security;

create policy "week_rescue_events_select_own" on public.week_rescue_events
  for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "week_rescue_events_insert_own" on public.week_rescue_events
  for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy "week_rescue_events_update_own" on public.week_rescue_events
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy "week_rescue_events_delete_own" on public.week_rescue_events
  for delete to authenticated
  using ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.week_rescue_events to authenticated;

-- ---------------------------------------------------------------------------
-- 8. Schedule History Entries (Lossless Undo / Re-apply Stacks)
-- ---------------------------------------------------------------------------

create table public.schedule_history_entries (
  id                      uuid primary key default gen_random_uuid(),
  user_id                 text not null default auth.uid() references auth."user"(id) on delete cascade,
  schedule_id             uuid not null,
  week_start_date         date not null check (extract(isodow from week_start_date) = 1),
  stack                   text not null check (stack in ('undo', 'redo')),
  position                integer not null check (position >= 0),
  action_type             text not null check (
    action_type in ('initial_plan', 'recalculate', 'apply_week_rescue', 'manual_edit')
  ),
  from_version            integer not null check (from_version >= 1),
  to_version              integer not null check (to_version = from_version + 1),
  summary                 text not null check (btrim(summary) <> ''),
  rescue_event_id         uuid,
  applied_option_id       text,
  constraints_fingerprint text not null check (constraints_fingerprint ~ '^sha256:[0-9a-f]{64}$'),
  before_snapshot         jsonb not null check (jsonb_typeof(before_snapshot) = 'object'),
  after_snapshot          jsonb not null check (jsonb_typeof(after_snapshot) = 'object'),
  diff                    jsonb not null check (jsonb_typeof(diff) = 'object'),
  created_at              timestamptz not null default now(),
  constraint schedule_history_version_pair_unique unique (schedule_id, from_version, to_version),
  constraint schedule_history_stack_pos_unique unique (schedule_id, stack, position),
  constraint schedule_history_schedule_fk foreign key (schedule_id, user_id)
    references public.weekly_schedules (id, user_id) on delete cascade,
  constraint schedule_history_rescue_fk foreign key (rescue_event_id, user_id)
    references public.week_rescue_events (id, user_id) on delete set null (rescue_event_id)
);

create index schedule_history_user_week_idx
  on public.schedule_history_entries (user_id, week_start_date);
create index schedule_history_schedule_user_idx
  on public.schedule_history_entries (schedule_id, user_id);
create index schedule_history_rescue_user_idx
  on public.schedule_history_entries (rescue_event_id, user_id)
  where rescue_event_id is not null;

alter table public.schedule_history_entries enable row level security;

create policy "schedule_history_entries_select_own" on public.schedule_history_entries
  for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "schedule_history_entries_insert_own" on public.schedule_history_entries
  for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy "schedule_history_entries_update_own" on public.schedule_history_entries
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy "schedule_history_entries_delete_own" on public.schedule_history_entries
  for delete to authenticated
  using ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.schedule_history_entries to authenticated;
