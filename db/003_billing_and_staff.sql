-- Billing (Stripe, per agent seat) and the staff console.
--
-- None of these columns or tables are granted to the web app's restricted
-- role (doorstep_app): only the trusted server code (owner connection) reads
-- or changes billing state, staff accounts and the staff audit log. A broker
-- can never mark their own brokerage as paid.

-- ---------------------------------------------------------------------------
-- Billing state on each brokerage
-- ---------------------------------------------------------------------------
alter table firms
  -- Mirrors the Stripe subscription status, confirmed with Stripe's API (never
  -- taken from a webhook body). 'none' = card not added yet.
  add column billing_status text not null default 'none' check (billing_status in
    ('none', 'trialing', 'active', 'past_due', 'unpaid', 'canceled', 'incomplete', 'incomplete_expired', 'paused')),
  add column stripe_customer_id text unique,
  add column stripe_subscription_id text unique,
  add column stripe_item_id text,
  add column billed_seats int,
  add column trial_ends_at timestamptz,
  add column current_period_end timestamptz,
  add column cancel_at_period_end boolean not null default false,
  -- When payment first went wrong (past due, unpaid, canceled...). After the grace
  -- period the brokerage becomes read-only. Cleared as soon as it's paid again.
  add column billing_problem_since timestamptz,
  add column billing_checked_at timestamptz,
  -- Staff can let a brokerage use Doorstep without paying (pilots, partners).
  add column comped boolean not null default false,
  add column comped_reason text,
  add column suspended_reason text;

-- Brokerages that signed up before billing existed keep working for free
-- until staff decide otherwise in the console.
update firms set comped = true, comped_reason = 'Signed up before billing was turned on';

-- Stripe events already handled (webhooks can arrive more than once).
create table stripe_events (
  id text primary key,
  type text not null,
  firm_id uuid references firms(id),
  received_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Staff (you and your team, not brokers). Separate accounts, separate sessions.
-- Access also requires the email to be listed in STAFF_EMAILS on the server.
-- ---------------------------------------------------------------------------
create table staff_users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  name text not null,
  password_hash text not null,
  totp_secret text,
  totp_enabled boolean not null default false,
  disabled_at timestamptz,
  last_sign_in_at timestamptz,
  created_at timestamptz not null default now(),
  constraint staff_email_lower check (email = lower(email))
);

create table staff_sessions (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references staff_users(id),
  token_hash text not null unique,
  mfa_passed boolean not null default false,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  ip text,
  user_agent text
);
create index on staff_sessions(staff_id);

-- One-time links to create a staff account or reset its password.
create table staff_tokens (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  kind text not null check (kind in ('setup', 'reset')),
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

-- Everything staff do (suspend, comp, sync...). Append-only, like the activity log.
create table staff_audit (
  id bigint generated always as identity primary key,
  staff_id uuid references staff_users(id),
  firm_id uuid references firms(id),
  action text not null,
  detail jsonb not null default '{}',
  ip text,
  created_at timestamptz not null default now()
);
create index on staff_audit(firm_id, created_at);
create trigger staff_audit_append_only before update or delete on staff_audit for each row execute function app.append_only();
create trigger staff_audit_no_truncate before truncate on staff_audit for each statement execute function app.append_only();

-- Belt and braces: the web app's role has no grants on these tables, and
-- row-level security with no policies would refuse it rows anyway.
alter table stripe_events enable row level security;
alter table staff_users enable row level security;
alter table staff_sessions enable row level security;
alter table staff_tokens enable row level security;
alter table staff_audit enable row level security;
