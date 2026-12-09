-- J's Kitchen POS: shared database. Paste all of this in Supabase > SQL Editor and press Run.
-- Safe to run again. Only accounts listed in pos_members can read or write.

create sequence if not exists pos_seq;
create sequence if not exists pos_device_seq;

create table if not exists pos_members (user_id uuid primary key);
create table if not exists pos_ops (op_id text primary key);
create table if not exists pos_records (
  store text not null,
  id text not null,
  data jsonb not null,
  deleted boolean not null default false,
  seq bigint not null,
  primary key (store, id)
);
create index if not exists pos_records_seq on pos_records (seq);

create or replace function pos_is_member() returns boolean
language sql stable security definer set search_path = public as
$$ select exists (select 1 from pos_members where user_id = auth.uid()) $$;

alter table pos_members enable row level security;
alter table pos_ops enable row level security;
alter table pos_records enable row level security;

drop policy if exists pos_ops_member on pos_ops;
create policy pos_ops_member on pos_ops for all to authenticated using (pos_is_member()) with check (pos_is_member());
drop policy if exists pos_records_member on pos_records;
create policy pos_records_member on pos_records for all to authenticated using (pos_is_member()) with check (pos_is_member());

-- Stock is added up from changes, so two devices selling at once do not overwrite each other
create or replace function pos_merge(old jsonb, new jsonb, delta jsonb) returns jsonb
language plpgsql immutable set search_path = public as $$
declare f text; result jsonb := new;
begin
  foreach f in array array['stock','reserved'] loop
    if jsonb_typeof(delta -> f) = 'number' and jsonb_typeof(old -> f) = 'number' and jsonb_typeof(new -> f) = 'number' then
      result := jsonb_set(result, array[f], to_jsonb(round((old ->> f)::numeric + (delta ->> f)::numeric, 6)));
    end if;
  end loop;
  return result;
end $$;

-- One call saves a whole batch or nothing. A change sent twice is applied once.
create or replace function pos_push(ops jsonb) returns void
language plpgsql security invoker set search_path = public as $$
declare o jsonb;
begin
  if not pos_is_member() then raise exception 'This account is not allowed.'; end if;
  if jsonb_array_length(ops) > 200 then raise exception 'Too many changes at once.'; end if;
  perform pg_advisory_xact_lock(724001);
  for o in select * from jsonb_array_elements(ops) loop
    insert into pos_ops (op_id) values (o ->> 'id') on conflict do nothing;
    if not found then continue; end if;
    insert into pos_records as r (store, id, data, deleted, seq)
    values (o ->> 'store', o ->> 'key', coalesce(o -> 'data', '{}'::jsonb), coalesce((o ->> 'deleted')::boolean, false), nextval('pos_seq'))
    on conflict (store, id) do update
      set data = pos_merge(r.data, excluded.data, o -> 'delta'), deleted = excluded.deleted, seq = excluded.seq;
  end loop;
end $$;

-- Letters B to Z for additional devices, so their transaction numbers never match the main device's
create or replace function pos_new_device() returns text
language plpgsql security definer set search_path = public as $$
begin
  if not pos_is_member() then raise exception 'This account is not allowed.'; end if;
  return chr(66 + ((nextval('pos_device_seq') - 1) % 25)::int);
end $$;

revoke all on pos_members, pos_ops, pos_records from anon, authenticated;
grant select, insert, update on pos_ops, pos_records to authenticated;
grant usage on sequence pos_seq to authenticated;
revoke execute on function pos_push(jsonb), pos_new_device(), pos_is_member() from public, anon;
grant execute on function pos_push(jsonb), pos_new_device(), pos_is_member(), pos_merge(jsonb, jsonb, jsonb) to authenticated;

-- LAST STEP: first make the shop user (Authentication > Users > Add user), then put that email below and run this line.
-- insert into pos_members select id from auth.users where email = 'PALITAN-NG-EMAIL' on conflict do nothing;
