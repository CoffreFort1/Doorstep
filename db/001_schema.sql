-- Doorstep schema: one broker, many deals, each with a client and helpers.
-- Every deal-level table carries deal_id and is protected by row-level
-- security (002_security.sql). The web app connects as `doorstep_app`, which
-- cannot bypass it.

create schema if not exists app;

-- ---------------------------------------------------------------------------
-- People and sign-in (managed by the trusted auth module)
-- ---------------------------------------------------------------------------
-- A brokerage (one customer of Doorstep). Every broker belongs to exactly one.
create table firms (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  phone text,
  status text not null default 'active' check (status in ('active', 'suspended')),
  created_at timestamptz not null default now()
);

create table users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  name text not null,
  phone text,
  role text not null check (role in ('broker', 'person')),
  firm_id uuid references firms(id),           -- brokers only
  firm_role text check (firm_role in ('owner', 'admin', 'agent')),
  password_hash text,                          -- broker only; clients never have passwords
  totp_secret text,
  totp_enabled boolean not null default false,
  disabled_at timestamptz,
  created_at timestamptz not null default now(),
  constraint email_lower check (email = lower(email)),
  constraint broker_has_firm check ((role = 'broker') = (firm_id is not null and firm_role is not null))
);
create index on users(firm_id);

-- Invitations for agents to join a brokerage.
create table broker_invites (
  id uuid primary key default gen_random_uuid(),
  firm_id uuid not null references firms(id),
  email text not null,
  firm_role text not null check (firm_role in ('admin', 'agent')),
  token_hash text not null unique,
  invited_by uuid not null references users(id),
  expires_at timestamptz not null,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create table sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id),
  kind text not null check (kind in ('broker', 'door')),
  token_hash text not null unique,
  mfa_passed boolean not null default false,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  ip text,
  user_agent text
);
create index on sessions(user_id);

create table auth_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references users(id),
  email text not null,
  kind text not null check (kind in ('password_reset', 'magic_link')),
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Deals and the people in them
-- ---------------------------------------------------------------------------
create table deals (
  id uuid primary key default gen_random_uuid(),
  firm_id uuid not null references firms(id),
  broker_id uuid not null references users(id),     -- the agent handling the deal
  address text not null,
  city text,
  state text,
  kind text not null,
  status text not null default 'active' check (status in ('active', 'closed', 'archived')),
  broker_last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  closed_at timestamptz
);

create index on deals(firm_id);
create index on deals(broker_id);

create table deal_people (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid not null references deals(id),
  user_id uuid not null references users(id),
  role text not null check (role in ('client', 'helper')),
  relation text,                               -- "Daughter", "Attorney" (helpers)
  can_act boolean not null default true,       -- helpers may be view-only
  invited_by uuid references users(id),
  last_seen_at timestamptz,
  last_read_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  removed_at timestamptz
);
create unique index deal_people_once on deal_people(deal_id, user_id) where removed_at is null;

-- Each person's personal "front door" link. The link alone never signs anyone
-- in: a 6-digit code sent to their email (or phone) is also required.
create table door_links (
  id uuid primary key default gen_random_uuid(),
  deal_person_id uuid not null references deal_people(id),
  token_hash text not null unique,
  token_enc text,                              -- encrypted copy, so the broker can copy the link again
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
create table door_codes (
  id uuid primary key default gen_random_uuid(),
  door_link_id uuid not null references door_links(id),
  code_hash text not null,
  attempts int not null default 0,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Documents, checklist, conversation
-- ---------------------------------------------------------------------------
create table documents (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid not null references deals(id),
  name text not null,
  -- review: client should read/sign; records: for their files; signed: done;
  -- from_client: something the client sent; private: broker only, never shown to clients
  section text not null check (section in ('review', 'records', 'signed', 'from_client', 'private')),
  note text,
  storage_path text not null,
  mime_type text not null,
  size_bytes bigint not null,
  sha256 text not null,
  version int not null default 1,
  replaces uuid references documents(id),
  replaced_by uuid references documents(id),
  uploaded_by uuid not null references users(id),
  scan_status text not null default 'pending' check (scan_status in ('pending', 'clean', 'infected')),
  text_status text not null default 'pending' check (text_status in ('pending', 'ready', 'needs_ocr', 'failed', 'password_protected', 'unsupported')),
  text_error text,
  page_count int,
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index on documents(deal_id);

create table doc_views (
  document_id uuid not null references documents(id),
  user_id uuid not null references users(id),
  deal_id uuid not null references deals(id),
  first_viewed_at timestamptz not null default now(),
  last_viewed_at timestamptz not null default now(),
  primary key (document_id, user_id)
);

create table doc_passages (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid not null references deals(id),
  document_id uuid not null references documents(id),
  ordinal int not null,
  label text not null,
  locator jsonb not null default '{}',
  text text not null,
  tsv tsvector generated always as (to_tsvector('english', text)) stored
);
create index on doc_passages using gin(tsv);
create index on doc_passages(document_id);

create table checklist_items (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid not null references deals(id),
  label text not null,
  kind text not null check (kind in ('sign', 'upload', 'review', 'other')),
  who text not null check (who in ('client', 'other')),
  doc_id uuid references documents(id),
  sign_url text,                               -- e-signature link (DocuSign, Dropbox Sign, dotloop...)
  position int not null default 0,
  done boolean not null default false,
  done_at timestamptz,
  done_by uuid references users(id),
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index on checklist_items(deal_id);

create table comments (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid not null references deals(id),
  document_id uuid not null references documents(id),
  page int,
  author_id uuid not null references users(id),
  text text not null,
  resolved_at timestamptz,
  created_at timestamptz not null default now()
);

create table messages (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid not null references deals(id),
  sender_id uuid not null references users(id),
  text text not null,
  created_at timestamptz not null default now()
);
create index on messages(deal_id, created_at);

-- What clients typed into "Ask" (shown to the broker: what are they confused about?)
create table searches (
  id bigint generated always as identity primary key,
  deal_id uuid not null references deals(id),
  user_id uuid not null references users(id),
  q text not null,
  hit boolean not null,
  created_at timestamptz not null default now()
);

-- Activity log (append-only): who opened, uploaded, changed or signed what.
create table activity (
  id bigint generated always as identity primary key,
  deal_id uuid references deals(id),
  user_id uuid references users(id),
  action text not null,
  target_id uuid,
  detail jsonb not null default '{}',
  ip text,
  created_at timestamptz not null default now()
);
create index on activity(deal_id, created_at);

create or replace function app.append_only() returns trigger language plpgsql as $$
begin raise exception '% is append-only', tg_table_name; end $$;
create trigger activity_append_only before update or delete on activity for each row execute function app.append_only();
create trigger activity_no_truncate before truncate on activity for each statement execute function app.append_only();

create or replace function app.no_hard_delete() returns trigger language plpgsql as $$
begin raise exception 'hard delete is not allowed on %', tg_table_name; end $$;
do $$ declare t text; begin
  foreach t in array array['firms', 'deals', 'deal_people', 'documents', 'doc_passages', 'checklist_items', 'messages', 'comments'] loop
    execute format('create trigger %I_no_delete before delete on %I for each row execute function app.no_hard_delete()', t, t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- DocuSign
-- ---------------------------------------------------------------------------
-- One DocuSign account per brokerage. Tokens are encrypted by the app and
-- never readable by the web app's database role.
create table docusign_connections (
  firm_id uuid primary key references firms(id),
  account_id text not null,
  account_name text,
  base_uri text not null,
  access_token_enc text not null,
  refresh_token_enc text not null,
  expires_at timestamptz not null,
  connected_by uuid references users(id),
  connected_by_email text,
  connected_at timestamptz not null default now(),
  last_error text
);

-- One envelope per "Send for signature".
create table signature_requests (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid not null references deals(id),
  document_id uuid not null references documents(id),
  item_id uuid references checklist_items(id),
  envelope_id text unique,
  status text not null default 'draft' check (status in ('draft', 'sent', 'delivered', 'completed', 'declined', 'voided', 'failed')),
  webhook_token_hash text not null,
  signed_document_id uuid references documents(id),
  created_by uuid not null references users(id),
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  completed_at timestamptz,
  last_checked_at timestamptz,
  last_error text
);
create index on signature_requests(deal_id);
create trigger signature_requests_no_delete before delete on signature_requests for each row execute function app.no_hard_delete();

create table signature_signers (
  request_id uuid not null references signature_requests(id),
  deal_person_id uuid not null references deal_people(id),
  deal_id uuid not null references deals(id),
  recipient_id text not null,
  routing_order int not null default 1,
  status text not null default 'pending' check (status in ('pending', 'signed', 'declined')),
  signed_at timestamptz,
  primary key (request_id, deal_person_id)
);

-- ---------------------------------------------------------------------------
-- Background jobs and AI usage
-- ---------------------------------------------------------------------------
create table jobs (
  id bigint generated always as identity primary key,
  kind text not null,
  payload jsonb not null,
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  attempts int not null default 0,
  run_after timestamptz not null default now(),
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on jobs(status, run_after);

create table ai_usage (
  deal_id uuid not null references deals(id),
  month date not null,
  questions int not null default 0,
  input_tokens bigint not null default 0,
  output_tokens bigint not null default 0,
  primary key (deal_id, month)
);
