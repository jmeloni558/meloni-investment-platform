-- Only the automatic listener remembers its switch across Windows sign-ins.
-- An approved-list run and a status-only listener retain their opt-in rules.
alter table private.dashboard_automation add column matching_since timestamptz;

create or replace function public.dashboard_automations() returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
  if not exists(select from public.order_members where user_id=auth.uid()) then
    raise exception 'Dashboard access required';
  end if;
  select jsonb_agg(jsonb_build_object(
    'code',code,'enabled',enabled and (code<>'stewart' or live or automatic),
    'revision',revision,'changed',changed_at,'checked',checked_at,
    'connected',live and not automatic and slots>0,
    'standby',live and not automatic and slots=0,
    'automatic',automatic,'online',live,
    'phase',phase,'slots',slots,'verified',verified,'review',review
  ) order by code) into result
  from (select a.*, listener is not null and checked_at>now()-interval '3 minutes' as live,
        coalesce(code='stewart' and phase like 'auto-%',false) as automatic
        from private.dashboard_automation a) s;
  return result;
end $$;

create or replace function public.set_dashboard_automation(p_code text,p_enabled boolean,p_revision int)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if not exists(select from public.order_members where user_id=auth.uid()) then
    raise exception 'Dashboard access required';
  end if;
  update private.dashboard_automation set enabled=p_enabled,revision=revision+1,changed_at=now(),
    matching_since=case when p_enabled and phase like 'auto-%' then now() end
    where code=p_code and revision=p_revision and p_enabled is not null
      and (code<>'stewart' or not p_enabled or
          (listener is not null and checked_at>now()-interval '3 minutes'
           and (phase like 'auto-%' or slots between 0 and 40)));
  if not found then raise exception 'Refresh automation status before making this change'; end if;
  return public.dashboard_automations();
end $$;

create or replace function public.stewart_monitor_check(p_run uuid,p_phase text,p_slots int,p_verified int,p_review int)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  prev private.dashboard_automation;
  automated boolean := p_phase like 'auto-%';
  same_mode boolean;
  reset_run boolean;
  result jsonb;
  cutoff timestamptz;
  events jsonb;
begin
  if not exists(select from public.order_members where user_id=auth.uid() and photo_owner=auth.uid())
     or p_run is null or p_phase is null or p_phase not in
       ('ready','watching','check','stopped','auto-start','auto-poll','auto-watch','auto-check','auto-stopped')
     or p_slots is null or p_slots<0 or p_slots>100000 or p_verified is null or p_review is null
     or (not automated and (p_slots>40 or (p_slots=0 and p_phase not in ('ready','stopped'))))
     or p_verified not between 0 and p_slots or p_review not between 0 and p_slots-p_verified
     then raise exception 'Invalid desktop check'; end if;
  select * into strict prev from private.dashboard_automation where code='stewart' for update;
  same_mode := coalesce(prev.phase like 'auto-%',false)=automated;
  if (prev.listener is distinct from p_run and (p_phase not in ('ready','auto-start') or
      (prev.listener is not null and prev.checked_at>now()-interval '3 minutes'))) or
      (prev.listener=p_run and not same_mode) then
    raise exception 'Check the active desktop session';
  end if;
  reset_run := prev.listener is distinct from p_run or prev.checked_at<=now()-interval '3 minutes'
               or p_phase in ('stopped','auto-stopped') or (not automated and prev.slots is distinct from p_slots);
  update private.dashboard_automation set
    checked_at=now(),listener=case when p_phase not in ('stopped','auto-stopped') then p_run end,
    phase=p_phase,slots=p_slots,verified=p_verified,review=p_review,
    enabled=enabled and (not reset_run or (automated and same_mode)),
    matching_since=case when automated and same_mode and enabled
      then case when reset_run then now() else matching_since end end,
    revision=revision+case when reset_run then 1 else 0 end,
    changed_at=case when enabled and reset_run and not (automated and same_mode) then now() else changed_at end
  where code='stewart'
  returning jsonb_build_object('enabled',enabled,'revision',revision),matching_since into result,cutoff;

  -- The control panel never receives events. Only the active owner sees their
  -- new completions, bounded to this activation and the recent polling window.
  if p_phase='auto-poll' and cutoff is not null then
    select coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb) into events from (
      select p.id, p.completed_at as stamp,
        (f.on_hold is not false or f.complete is not false or f.needs_photos is not true or
         f.list_name is not null or f.former_list_task is not false or
         p.archived_at is not null or p.deleting_at is not null or
         exists(select from public.field_orders f2 where f2.photo_id=p.id and f2.id<>f.id)) as blocked
      from public.photo_properties p join public.field_orders f on f.photo_id=p.id
      where p.user_id=auth.uid() and f.client='Stewart Valuation' and f.kind='Int BPO'
        and p.completed_at>greatest(cutoff,now()-interval '15 minutes') and p.completed_at<=now()
      order by p.completed_at desc limit 201
    ) q;
    result := result || jsonb_build_object('events',events,'since',cutoff);
  end if;
  return result;
end $$;
