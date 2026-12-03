import type { PoolConfig } from "pg";

/**
 * Connection settings shared by the app, the worker and the migrate script.
 * For hosted Postgres (Supabase) set DATABASE_SSL_CA to the provider's CA
 * certificate (PEM text) so the connection is encrypted AND the server's
 * identity is verified.
 */
export function pgConfig(connectionString: string, extra: PoolConfig = {}): PoolConfig {
  const ca = process.env.DATABASE_SSL_CA?.replace(/\\n/g, "\n").trim();
  if (!ca) return { connectionString, ...extra };
  const url = new URL(connectionString);
  url.searchParams.delete("sslmode"); // the explicit ssl setting below takes over
  return { connectionString: url.toString(), ssl: { ca, rejectUnauthorized: true }, ...extra };
}
