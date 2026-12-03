import pg from "pg";
import { env } from "./env";
import { pgConfig } from "./pg-config";

// Two pools:
//  - appPool connects as `doorstep_app` (no BYPASSRLS). Every request runs
//    inside withUser(), which pins app.user_id for that transaction only.
//  - adminPool is the owner connection, used solely by the auth module,
//    bootstrap operations (create deal, accept invite) and the worker.
const g = globalThis as unknown as { __appPool?: pg.Pool; __adminPool?: pg.Pool };

export function appPool() {
  return (g.__appPool ??= new pg.Pool(pgConfig(env.databaseUrl, { max: 10 })));
}
export function adminPool() {
  return (g.__adminPool ??= new pg.Pool(pgConfig(env.databaseUrlAdmin, { max: 5 })));
}

export type Db = pg.PoolClient;

export async function withUser<T>(userId: string, fn: (db: Db) => Promise<T>): Promise<T> {
  const client = await appPool().connect();
  try {
    await client.query("begin");
    await client.query("select set_config('app.user_id', $1, true)", [userId]);
    const out = await fn(client);
    await client.query("commit");
    return out;
  } catch (e) {
    await client.query("rollback").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export async function withAdmin<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  const client = await adminPool().connect();
  try {
    await client.query("begin");
    const out = await fn(client);
    await client.query("commit");
    return out;
  } catch (e) {
    await client.query("rollback").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export async function closePools() {
  await g.__appPool?.end(); g.__appPool = undefined;
  await g.__adminPool?.end(); g.__adminPool = undefined;
}
