-- Returning a property order to field work reuses its existing upload destination.
create function private.reopen_held_order_photos() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.photo_properties
     set completed_at = null, archived_at = null
   where id = new.photo_id
     and deleting_at is null
     and (completed_at is not null or archived_at is not null);
  return null;
end;
$$;

revoke all on function private.reopen_held_order_photos() from public, anon, authenticated;

create trigger reopen_held_order_photos
after update of on_hold on public.field_orders
for each row when (
  old.on_hold and not new.on_hold and not new.complete
  and new.list_name is null and not new.former_list_task
  and new.needs_photos and new.photo_id is not null
)
execute function private.reopen_held_order_photos();
