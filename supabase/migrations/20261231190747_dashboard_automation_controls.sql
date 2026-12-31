-- The two enrolled dashboard users share a single field order queue.
-- Existing job producers continue to queue work. Only new claims are paused.
create table private.dashboard_automation (
  code text primary key,
  enabled boolean not null,
  revision integer not null default 1,
  changed_at timestamptz,
  checked_at timestamptz,
  listener uuid,
  phase text,
  slots int,
  verified int,
  review int
);
alter table private.dashboard_automation enable row level security;
revoke all on private.dashboard_automation from public,anon,authenticated;
insert into private.dashboard_automation(code,enabled) values
  ('stewart',false),('folders',true),('exports',true),('maps',true),
  ('outlook',true),('invoices',true),('letters',true);

create function public.dashboard_automations() returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
  if not exists(select from public.order_members where user_id=auth.uid()) then
    raise exception 'Dashboard access required';
  end if;
  select jsonb_agg(jsonb_build_object(
    'code',code,'enabled',enabled and (code<>'stewart' or live),
    'revision',revision,'changed',changed_at,'checked',checked_at,
    'connected',live,'phase',phase,'slots',slots,'verified',verified,'review',review
  ) order by code) into result
  from (select a.*, listener is not null and checked_at>now()-interval '3 minutes' as live
        from private.dashboard_automation a) s;
  return result;
end $$;

create function public.set_dashboard_automation(p_code text,p_enabled boolean,p_revision int)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if not exists(select from public.order_members where user_id=auth.uid()) then
    raise exception 'Dashboard access required';
  end if;
  update private.dashboard_automation set enabled=p_enabled,revision=revision+1,changed_at=now()
    where code=p_code and revision=p_revision and p_enabled is not null
      and (code<>'stewart' or not p_enabled or
          (listener is not null and checked_at>now()-interval '3 minutes' and slots>0));
  if not found then raise exception 'Refresh automation status before making this change'; end if;
  return public.dashboard_automations();
end $$;

-- Only the signed-in field owner can check in. The dashboard never receives
-- the run ID, credentials, property details, case IDs or watch list.
create function public.stewart_monitor_check(p_run uuid,p_phase text,p_slots int,p_verified int,p_review int)
returns jsonb language plpgsql security definer set search_path='' as $$
declare prev private.dashboard_automation; reset_run boolean; result jsonb;
begin
  if not exists(select from public.order_members where user_id=auth.uid() and photo_owner=auth.uid())
     or p_run is null or p_phase is null or p_phase not in ('ready','watching','check','stopped')
     or p_slots is null or p_slots not between 1 and 40 or p_verified is null or p_review is null
     or p_verified not between 0 and p_slots or p_review not between 0 and p_slots-p_verified
     then raise exception 'Invalid desktop check'; end if;
  select * into strict prev from private.dashboard_automation where code='stewart' for update;
  reset_run := prev.listener is distinct from p_run or prev.checked_at<=now()-interval '3 minutes'
               or p_phase='stopped' or prev.slots is distinct from p_slots;
  if prev.listener is distinct from p_run and (p_phase<>'ready' or
     (prev.listener is not null and prev.checked_at>now()-interval '3 minutes')) then
     raise exception 'Check the active desktop session';
  end if;
  update private.dashboard_automation set
    checked_at=now(), listener=case when p_phase<>'stopped' then p_run end,
    phase=p_phase,slots=p_slots,verified=p_verified,review=p_review,
    enabled=enabled and not reset_run,
    revision=revision+case when reset_run then 1 else 0 end,
    changed_at=case when enabled and reset_run then now() else changed_at end
  where code='stewart'
  returning jsonb_build_object('enabled',enabled,'revision',revision) into result;
  return result;
end $$;

revoke all on function public.dashboard_automations(),public.set_dashboard_automation(text,boolean,int),
  public.stewart_monitor_check(uuid,text,int,int,int) from public,anon,authenticated;
grant execute on function public.dashboard_automations(),public.set_dashboard_automation(text,boolean,int),
  public.stewart_monitor_check(uuid,text,int,int,int) to authenticated;

-- One check per worker request. These timestamps indicate a check, not a
-- successful job or even the existence of work. No queue payload is copied.
create function private.automation_allows(target text) returns boolean
language plpgsql security definer set search_path='' as $$
declare allowed boolean;
begin
  update private.dashboard_automation set checked_at=now() where code=target and code<>'stewart'
    returning enabled into allowed;
  return coalesce(allowed,false);
end $$;
revoke all on function private.automation_allows(text) from public,anon,authenticated;

-- Retain the original worker authentication, locking, retry and lease logic.
alter function public.next_order_folder(text) set schema private;
alter function public.claim_completed_photo_export(text) set schema private;
alter function public.claim_inspection_place() set schema private;
revoke all on function private.next_order_folder(text),private.claim_completed_photo_export(text),
  private.claim_inspection_place() from public,anon,authenticated;

create function public.next_order_folder(worker_key text) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if not exists(select from private.order_folder_worker where key_hash=sha256(convert_to(worker_key,'UTF8'))) then
    raise exception 'Invalid worker'; end if;
  if private.automation_allows('folders') then return private.next_order_folder(worker_key); end if;
  return null;
end $$;
create function public.claim_completed_photo_export(worker_key text) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if not exists(select from private.order_folder_worker where key_hash=sha256(convert_to(worker_key,'UTF8'))) then
    raise exception 'Invalid worker'; end if;
  if private.automation_allows('exports') then return private.claim_completed_photo_export(worker_key); end if;
  return null;
end $$;
create function public.claim_inspection_place() returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if not exists(select from public.order_members where user_id=auth.uid()) then
    raise exception 'Dashboard access required'; end if;
  if private.automation_allows('maps') then return private.claim_inspection_place(); end if;
  return null;
end $$;
revoke all on function public.next_order_folder(text),public.claim_completed_photo_export(text),
  public.claim_inspection_place() from public,anon,authenticated;
grant execute on function public.next_order_folder(text),public.claim_completed_photo_export(text) to anon;
grant execute on function public.claim_inspection_place() to authenticated;

-- Keep cron schedules and trigger names. A pause does not disconnect accounts
-- or alter appointments, invoices, files or queued requests.
alter function private.wake_outlook_worker() rename to dispatch_outlook_jobs;
alter function private.pull_outlook_visits() rename to dispatch_outlook_pull;
alter function private.wake_qbo_worker() rename to dispatch_invoice_jobs;
create function private.wake_outlook_worker() returns void
language plpgsql security definer set search_path='' as $$
begin
  if private.automation_allows('outlook') then perform private.dispatch_outlook_jobs(); end if;
end $$;
create function private.pull_outlook_visits() returns void
language plpgsql security definer set search_path='' as $$
begin
  if private.automation_allows('outlook') then perform private.dispatch_outlook_pull(); end if;
end $$;
create function private.wake_qbo_worker() returns void
language plpgsql security definer set search_path='' as $$
begin
  if private.automation_allows('invoices') then perform private.dispatch_invoice_jobs(); end if;
end $$;
revoke all on function private.wake_outlook_worker(),private.pull_outlook_visits(),
  private.wake_qbo_worker(),private.dispatch_outlook_jobs(),private.dispatch_outlook_pull(),
  private.dispatch_invoice_jobs() from public,anon,authenticated;
