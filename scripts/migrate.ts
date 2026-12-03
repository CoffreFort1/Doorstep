// Applies db/*.sql in order, once each. Creates the database (unless it is
// the provider's built-in "postgres" database, as on Supabase) and the
// restricted application role if they do not exist.
//   npm run db:migrate
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { pgConfig } from "../lib/pg-config";

export async function migrate(opts: { adminUrl: string; appPassword: string; log?: boolean }) {
  const url = new URL(opts.adminUrl);
  const dbName = decodeURIComponent(url.pathname.slice(1)) || "postgres";
  const say = (m: string) => opts.log && console.log(m);

  if (dbName !== "postgres") {
    const serverUrl = new URL(opts.adminUrl); serverUrl.pathname = "/postgres";
    const server = new pg.Client(pgConfig(serverUrl.toString()));
    await server.connect();
    const exists = await server.query("select 1 from pg_database where datname = $1", [dbName]);
    if (!exists.rowCount) { await server.query(`create database "${dbName.replace(/"/g, "")}"`); say(`created database ${dbName}`); }
    await server.end();
  }

  const db = new pg.Client(pgConfig(opts.adminUrl));
  await db.connect();
  // The application role: can log in, cannot bypass row-level security.
  const pw = opts.appPassword.replace(/'/g, "''");
  const role = await db.query("select 1 from pg_roles where rolname = 'doorstep_app'");
  if (!role.rowCount) {
    await db.query(`create role doorstep_app login password '${pw}' nosuperuser nobypassrls nocreatedb nocreaterole`);
    say("created role doorstep_app");
  } else {
    await db.query(`alter role doorstep_app login password '${pw}' nobypassrls`);
  }

  await db.query("create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())");
  const dir = path.resolve("db");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) {
    const done = await db.query("select 1 from schema_migrations where name = $1", [f]);
    if (done.rowCount) continue;
    say(`applying ${f}`);
    await db.query("begin");
    try {
      await db.query(fs.readFileSync(path.join(dir, f), "utf8"));
      await db.query("insert into schema_migrations(name) values ($1)", [f]);
      await db.query("commit");
    } catch (e) {
      await db.query("rollback");
      throw new Error(`Migration ${f} failed: ${(e as Error).message}`);
    }
  }

  // Supabase publishes the public schema through its own web API using the
  // roles "anon" and "authenticated", and grants them access to new tables by
  // default. This app never uses that API, so take every grant away again,
  // after every migration run (new tables included).
  const apiRoles = (await db.query(
    "select rolname from pg_roles where rolname in ('anon', 'authenticated') order by 1")).rows.map((r) => r.rolname as string);
  if (apiRoles.length) {
    const list = apiRoles.join(", ");
    await db.query(`revoke all on all tables in schema public from ${list}`);
    await db.query(`revoke all on all sequences in schema public from ${list}`);
    await db.query(`revoke all on all functions in schema public from ${list}`);
    await db.query(`revoke all on schema app from ${list}`);
    await db.query(`alter default privileges in schema public revoke all on tables from ${list}`);
    await db.query(`alter default privileges in schema public revoke all on sequences from ${list}`);
    await db.query(`alter default privileges in schema public revoke all on functions from ${list}`);
    say(`revoked public API access for: ${list}`);
  }
  await db.end();
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join("scripts", "migrate.ts"));
if (isMain) {
  await import("./load-env");
  const adminUrl = process.env.DATABASE_URL_ADMIN;
  const appPassword = process.env.DB_APP_PASSWORD;
  if (!adminUrl) { console.error("Set DATABASE_URL_ADMIN"); process.exit(1); }
  if (!appPassword || (process.env.NODE_ENV === "production" && (appPassword.length < 20 || appPassword === "change-me"))) {
    console.error("Set DB_APP_PASSWORD (at least 20 characters in production)"); process.exit(1);
  }
  migrate({ adminUrl, appPassword, log: true })
    .then(() => console.log("migrations complete"), (e) => { console.error(e.message); process.exit(1); });
}
