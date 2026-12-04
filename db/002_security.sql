-- Row-level security: who may see and do what, enforced by Postgres.
--   * The broker sees and manages their own deals.
--   * A client or helper sees only deals they are an active member of.
--   * Documents in the "private" section are never visible to clients or helpers.
--   * Files are hidden from everyone but the uploader until the virus scan passes.
--   * View-only helpers can read and comment, but not upload, message or tick items.
--   * Only the broker reads the activity log and the search log.

-- Functions below refer to each other; check their bodies when they run, not when created.
set local check_function_bodies = off;

create or replace function app.uid() returns uuid language sql stable as $$
  select nullif(current_setting('app.user_id', true), '')::uuid
$$;

create or replace function app.is_broker() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app.my_firm() is not null
$$;

-- The current broker's brokerage and role there (null for clients and helpers).
create or replace function app.my_firm() returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select u.firm_id from users u join firms f on f.id = u.firm_id
  where u.id = app.uid() and u.role = 'broker' and u.disabled_at is null and f.status = 'active'
$$;

create or replace function app.is_firm_admin() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from users u join firms f on f.id = u.firm_id
    where u.id = app.uid() and u.role = 'broker' and u.disabled_at is null and f.status = 'active'
      and u.firm_role in ('owner', 'admin'))
$$;

create or replace function app.same_firm(p_user uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from users u where u.id = p_user and u.role = 'broker' and u.disabled_at is null and u.firm_id = app.my_firm())
$$;

-- Broker side of a deal: the agent handling it, or an owner/admin of that brokerage.
create or replace function app.is_broker_of(p_deal uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from deals d
    where d.id = p_deal and d.firm_id = app.my_firm()
      and (d.broker_id = app.uid() or app.is_firm_admin()))
$$;

-- 'client' | 'helper' | null, for the current user in this deal
create or replace function app.person_role(p_deal uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select dp.role from deal_people dp join users u on u.id = dp.user_id
  where dp.deal_id = p_deal and dp.user_id = app.uid() and dp.removed_at is null and u.disabled_at is null
  limit 1
$$;

create or replace function app.in_deal(p_deal uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app.is_broker_of(p_deal) or app.person_role(p_deal) is not null
$$;

-- Broker, the client, or a helper who was given "can act"
create or replace function app.can_act(p_deal uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app.is_broker_of(p_deal) or exists (
    select 1 from deal_people dp join users u on u.id = dp.user_id
    join deals d on d.id = dp.deal_id
    where dp.deal_id = p_deal and dp.user_id = app.uid() and dp.removed_at is null and u.disabled_at is null
      and d.status = 'active' and (dp.role = 'client' or dp.can_act))
$$;

create or replace function app.can_see_document(p_doc uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from documents d where d.id = p_doc and d.deleted_at is null and (
    app.is_broker_of(d.deal_id)
    or (app.person_role(d.deal_id) is not null and d.section <> 'private'
        and (d.scan_status = 'clean' or d.uploaded_by = app.uid()))))
$$;

create or replace function app.shares_deal_with(p_user uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app.same_firm(p_user) or exists (
    select 1 from deals d
    where (app.is_broker_of(d.id) or exists (select 1 from deal_people a where a.deal_id = d.id and a.user_id = app.uid() and a.removed_at is null))
      and (d.broker_id = p_user or exists (select 1 from deal_people b where b.deal_id = d.id and b.user_id = p_user and b.removed_at is null)))
$$;

-- Clients see the name of the brokerage handling their deal.
create or replace function app.firm_visible(p_firm uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_firm = app.my_firm() or exists (select 1 from deals d where d.firm_id = p_firm and app.person_role(d.id) is not null)
$$;

-- A client (or acting helper) ticks off their own to-do item.
create or replace function app.complete_item(p_item uuid, p_done boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare it checklist_items;
begin
  select * into it from checklist_items where id = p_item and deleted_at is null;
  if it.id is null or not app.can_act(it.deal_id) then raise exception 'not allowed' using errcode = '42501'; end if;
  if not app.is_broker_of(it.deal_id) and it.who <> 'client' then raise exception 'not allowed' using errcode = '42501'; end if;
  update checklist_items set done = p_done, done_at = case when p_done then now() end, done_by = case when p_done then app.uid() end
  where id = p_item;
end $$;

-- Record that the current user opened a document.
create or replace function app.mark_viewed(p_doc uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare dl uuid;
begin
  if not app.can_see_document(p_doc) then raise exception 'not allowed' using errcode = '42501'; end if;
  select deal_id into dl from documents where id = p_doc;
  insert into doc_views(document_id, user_id, deal_id) values (p_doc, app.uid(), dl)
  on conflict (document_id, user_id) do update set last_viewed_at = now();
end $$;

-- Read marks and "last seen" for the current user.
create or replace function app.touch(p_deal uuid, p_read boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if app.is_broker_of(p_deal) then
    update deals set broker_last_seen_at = now() where id = p_deal and p_read;
  else
    update deal_people set last_seen_at = now(), last_read_at = case when p_read then now() else last_read_at end
    where deal_id = p_deal and user_id = app.uid() and removed_at is null;
  end if;
end $$;

create or replace function app.bump_ai_usage(p_deal uuid, p_in bigint, p_out bigint) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not app.in_deal(p_deal) then raise exception 'not allowed' using errcode = '42501'; end if;
  insert into ai_usage(deal_id, month, questions, input_tokens, output_tokens) values (p_deal, date_trunc('month', now())::date, 1, p_in, p_out)
  on conflict (deal_id, month) do update set questions = ai_usage.questions + 1,
    input_tokens = ai_usage.input_tokens + excluded.input_tokens, output_tokens = ai_usage.output_tokens + excluded.output_tokens;
end $$;

create or replace function app.ai_questions_this_month(p_deal uuid) returns int
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select questions from ai_usage where deal_id = p_deal and month = date_trunc('month', now())::date), 0)
  where app.in_deal(p_deal)
$$;

-- Child rows must belong to the same deal as their parent.
create or replace function app.check_deal() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare parent uuid;
begin
  if tg_table_name in ('doc_passages', 'comments', 'doc_views', 'signature_requests') then select deal_id into parent from documents where id = new.document_id;
  elsif tg_table_name = 'signature_signers' then select deal_id into parent from deal_people where id = new.deal_person_id;
  elsif tg_table_name = 'checklist_items' then
    if new.doc_id is null then return new; end if;
    select deal_id into parent from documents where id = new.doc_id;
  end if;
  if parent is distinct from new.deal_id then raise exception '% belongs to another deal', tg_table_name using errcode = '42501'; end if;
  return new;
end $$;
do $$ declare t text; begin
  foreach t in array array['doc_passages', 'comments', 'doc_views', 'checklist_items', 'signature_requests', 'signature_signers'] loop
    execute format('create trigger %I_same_deal before insert or update on %I for each row execute function app.check_deal()', t, t);
  end loop;
end $$;

-- A new version marks the old one replaced.
create or replace function app.after_doc_insert() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.replaces is not null then
    update documents set replaced_by = new.id where id = new.replaces and deal_id = new.deal_id and replaced_by is null;
  end if;
  return new;
end $$;
create trigger documents_after_insert after insert on documents for each row execute function app.after_doc_insert();

-- ---------------------------------------------------------------------------
alter table firms enable row level security;
alter table broker_invites enable row level security;
alter table signature_requests enable row level security;
alter table signature_signers enable row level security;
alter table users enable row level security;
alter table deals enable row level security;
alter table deal_people enable row level security;
alter table documents enable row level security;
alter table doc_views enable row level security;
alter table doc_passages enable row level security;
alter table checklist_items enable row level security;
alter table comments enable row level security;
alter table messages enable row level security;
alter table searches enable row level security;
alter table activity enable row level security;
alter table ai_usage enable row level security;

create policy users_select on users for select using (id = app.uid() or app.shares_deal_with(id));
create policy users_update_self on users for update using (id = app.uid()) with check (id = app.uid());

create policy firms_select on firms for select using (app.firm_visible(id));
create policy firms_update on firms for update using (id = app.my_firm() and app.is_firm_admin()) with check (id = app.my_firm() and app.is_firm_admin());

create policy invites_select on broker_invites for select using (firm_id = app.my_firm() and app.is_firm_admin());
create policy invites_insert on broker_invites for insert with check (firm_id = app.my_firm() and app.is_firm_admin() and invited_by = app.uid());
create policy invites_update on broker_invites for update using (firm_id = app.my_firm() and app.is_firm_admin()) with check (firm_id = app.my_firm());

-- Written over the row's own columns so the checks also hold while inserting.
create policy deals_select on deals for select using (
  (firm_id = app.my_firm() and (broker_id = app.uid() or app.is_firm_admin())) or app.person_role(id) is not null);
create policy deals_insert on deals for insert with check (
  firm_id = app.my_firm() and app.same_firm(broker_id) and (broker_id = app.uid() or app.is_firm_admin()));
-- Only owners/admins can hand a deal to another agent.
create policy deals_update on deals for update
  using (firm_id = app.my_firm() and (broker_id = app.uid() or app.is_firm_admin()))
  with check (firm_id = app.my_firm() and app.same_firm(broker_id) and (broker_id = app.uid() or app.is_firm_admin()));

create policy sigreq_select on signature_requests for select using (app.in_deal(deal_id));
create policy sigreq_insert on signature_requests for insert with check (app.is_broker_of(deal_id) and created_by = app.uid() and status = 'draft');
create policy sigsign_select on signature_signers for select using (app.in_deal(deal_id));
create policy sigsign_insert on signature_signers for insert with check (app.is_broker_of(deal_id));

create policy people_select on deal_people for select using (app.in_deal(deal_id));
create policy people_update on deal_people for update
  using (app.is_broker_of(deal_id) or (role = 'helper' and app.person_role(deal_id) = 'client'))
  with check (app.is_broker_of(deal_id) or (role = 'helper' and app.person_role(deal_id) = 'client'));

create policy docs_select on documents for select using (
  deleted_at is null and (
    app.is_broker_of(deal_id)
    or (app.person_role(deal_id) is not null and section <> 'private' and (scan_status = 'clean' or uploaded_by = app.uid()))));
create policy docs_insert on documents for insert with check (
  uploaded_by = app.uid() and scan_status = 'pending' and text_status = 'pending' and (
    app.is_broker_of(deal_id) or (section = 'from_client' and app.can_act(deal_id))));
create policy docs_update on documents for update using (app.is_broker_of(deal_id)) with check (app.is_broker_of(deal_id));

create policy views_select on doc_views for select using (user_id = app.uid() or app.is_broker_of(deal_id));

create policy passages_select on doc_passages for select using (app.can_see_document(document_id));

create policy items_select on checklist_items for select using (deleted_at is null and app.in_deal(deal_id));
create policy items_insert on checklist_items for insert with check (app.is_broker_of(deal_id));
create policy items_update on checklist_items for update using (app.is_broker_of(deal_id)) with check (app.is_broker_of(deal_id));

create policy comments_select on comments for select using (app.can_see_document(document_id));
create policy comments_insert on comments for insert with check (author_id = app.uid() and app.can_see_document(document_id) and app.in_deal(deal_id));
create policy comments_update on comments for update using (app.is_broker_of(deal_id)) with check (app.is_broker_of(deal_id));

create policy messages_select on messages for select using (app.in_deal(deal_id));
create policy messages_insert on messages for insert with check (sender_id = app.uid() and app.can_act(deal_id));

create policy searches_select on searches for select using (app.is_broker_of(deal_id));
create policy searches_insert on searches for insert with check (user_id = app.uid() and app.in_deal(deal_id));

create policy activity_select on activity for select using (app.is_broker_of(deal_id));
create policy activity_insert on activity for insert with check (user_id = app.uid() and (deal_id is null or app.in_deal(deal_id)));

create policy ai_usage_select on ai_usage for select using (app.is_broker_of(deal_id));

-- ---------------------------------------------------------------------------
-- Grants for the application role. No access to sessions, door links, codes,
-- password or two-step secrets.
-- ---------------------------------------------------------------------------
revoke execute on all functions in schema app from public;
alter default privileges in schema app revoke execute on functions from public;
grant usage on schema public, app to doorstep_app;
grant execute on all functions in schema app to doorstep_app;
grant select (id, name, phone, status, created_at) on firms to doorstep_app;
grant update (name, phone) on firms to doorstep_app;
grant select (id, firm_id, email, firm_role, invited_by, expires_at, accepted_at, revoked_at, created_at) on broker_invites to doorstep_app;
grant insert on broker_invites to doorstep_app;
grant update (revoked_at) on broker_invites to doorstep_app;
grant select (id, email, name, phone, role, firm_id, firm_role, totp_enabled, disabled_at, created_at) on users to doorstep_app;
grant update (name, phone) on users to doorstep_app;
grant select, insert, update (address, city, state, kind, status, closed_at, broker_id) on deals to doorstep_app;
grant select (id, deal_id, document_id, item_id, envelope_id, status, signed_document_id, created_by, created_at, sent_at, completed_at, last_error) on signature_requests to doorstep_app;
grant insert on signature_requests to doorstep_app;
grant select, insert on signature_signers to doorstep_app;
grant select, update (removed_at, can_act, relation) on deal_people to doorstep_app;
grant select, insert, update (name, section, note, deleted_at) on documents to doorstep_app;
grant select on doc_views to doorstep_app;
grant select on doc_passages to doorstep_app;
grant select, insert, update (label, kind, who, doc_id, sign_url, position, done, done_at, done_by, deleted_at) on checklist_items to doorstep_app;
grant select, insert, update (resolved_at) on comments to doorstep_app;
grant select, insert on messages to doorstep_app;
grant select, insert on searches to doorstep_app;
grant select, insert on activity to doorstep_app;
grant select on ai_usage to doorstep_app;
grant insert on jobs to doorstep_app;
grant usage on all sequences in schema public to doorstep_app;
