-- Permit an authenticated, status-only connection with zero approvals.
-- A new session, a changed list size or an expired session always resets to Off.
create or replace function public.dashboard_automations() returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
  if not exists(select from public.order_members where user_id=auth.uid()) then
    raise exception 'Dashboard access required';
  end if;
  select jsonb_agg(jsonb_build_object(
    'code',code,'enabled',enabled and (code<>'stewart' or live),
    'revision',revision,'changed',changed_at,'checked',checked_at,
    -- Older dashboard clients only accept connected lists of one or more.
    'connected',live and slots>0,'standby',live and slots=0,
    'phase',phase,'slots',slots,'verified',verified,'review',review
  ) order by code) into result
  from (select a.*, listener is not null and checked_at>now()-interval '3 minutes' as live
        from private.dashboard_automation a) s;
  return result;
end $$;

create or replace function public.set_dashboard_automation(p_code text,p_enabled boolean,p_revision int)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if not exists(select from public.order_members where user_id=auth.uid()) then
    raise exception 'Dashboard access required';
  end if;
  update private.dashboard_automation set enabled=p_enabled,revision=revision+1,changed_at=now()
    where code=p_code and revision=p_revision and p_enabled is not null
      and (code<>'stewart' or not p_enabled or
          (listener is not null and checked_at>now()-interval '3 minutes' and slots between 0 and 40));
  if not found then raise exception 'Refresh automation status before making this change'; end if;
  return public.dashboard_automations();
end $$;

-- Only the signed-in field owner can check in. The dashboard never receives
-- the run ID, credentials, property details, case IDs or watch list.
create or replace function public.stewart_monitor_check(p_run uuid,p_phase text,p_slots int,p_verified int,p_review int)
returns jsonb language plpgsql security definer set search_path='' as $$
declare prev private.dashboard_automation; reset_run boolean; result jsonb;
begin
  if not exists(select from public.order_members where user_id=auth.uid() and photo_owner=auth.uid())
     or p_run is null or p_phase is null or p_phase not in ('ready','watching','check','stopped')
     or p_slots is null or p_slots not between 0 and 40 or p_verified is null or p_review is null
     or (p_slots=0 and p_phase not in ('ready','stopped'))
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
