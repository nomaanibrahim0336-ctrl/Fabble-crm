-- =============================================================================
-- Migration 12: Auto-create a profiles row on signup (spec section 7).
--
-- Every new auth.users row gets a public.profiles row:
--   * full_name comes from raw_user_meta_data->>'full_name' (set by the
--     signup form / admin invite).
--   * The very first user becomes 'owner'; everyone after defaults to
--     'viewer' and the owner promotes them on /settings/team.
--   * is_active defaults to true (column default).
-- =============================================================================

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  assigned_role text;
begin
  -- First user bootstraps the workspace as owner. The trigger runs serially
  -- per insert; lock the table to avoid two concurrent first signups both
  -- seeing an empty profiles table.
  lock table public.profiles in share row exclusive mode;

  if exists (select 1 from public.profiles) then
    assigned_role := 'viewer';
  else
    assigned_role := 'owner';
  end if;

  insert into public.profiles (id, full_name, role)
  values (
    new.id,
    nullif(new.raw_user_meta_data ->> 'full_name', ''),
    assigned_role
  );

  return new;
end;
$$;

comment on function public.handle_new_user() is
  'Creates a profiles row for each new auth user. First user becomes owner, the rest default to viewer.';

create trigger trg_on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();
