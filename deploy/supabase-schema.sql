-- ============================================================================
-- LumiNote Pro — Supabase PostgreSQL Cloud Sync Schema (with RLS)
-- Paste into Supabase Dashboard -> SQL Editor -> Run
-- ============================================================================

create table if not exists public.luminote_vaults (
  user_id uuid primary key references auth.users(id) on delete cascade,
  vault_json jsonb not null default '{"folders":[],"notes":[]}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.luminote_vaults enable row level security;

drop policy if exists "Users can read own vault" on public.luminote_vaults;
create policy "Users can read own vault"
  on public.luminote_vaults for select
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own vault" on public.luminote_vaults;
create policy "Users can insert own vault"
  on public.luminote_vaults for insert
  with check (auth.uid() = user_id);

drop policy if exists "Users can update own vault" on public.luminote_vaults;
create policy "Users can update own vault"
  on public.luminote_vaults for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create or replace function public.handle_luminote_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists on_luminote_vault_updated on public.luminote_vaults;
create trigger on_luminote_vault_updated
  before update on public.luminote_vaults
  for each row execute procedure public.handle_luminote_updated_at();
