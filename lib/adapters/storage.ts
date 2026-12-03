// Private file storage. Nothing is ever public: the app streams bytes only
// after a permission check (see services/files.ts).
//
// Every object is encrypted by the app (AES-256-GCM, key derived from
// APP_SECRET) before it leaves the server, on top of whatever encryption the
// storage provider applies. A leaked bucket alone reveals nothing.
//
//   STORAGE_DRIVER=local  encrypted files on disk (development, single server)
//   STORAGE_DRIVER=s3     any S3-compatible private bucket: Supabase Storage,
//                         AWS S3, Cloudflare R2 (staging and production)
import fs from "node:fs/promises";
import path from "node:path";
import { S3Client, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { env } from "../env";
import { encrypt, decrypt } from "../crypto";

export interface Storage {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
}

function checkKey(key: string) {
  if (!/^[a-zA-Z0-9/_-]+$/.test(key) || key.includes("..") || key.startsWith("/")) throw new Error("Invalid storage key");
}

class LocalStorage implements Storage {
  private resolve(key: string) {
    checkKey(key);
    const root = path.resolve(env.storageDir);
    const full = path.resolve(root, key);
    if (!full.startsWith(root + path.sep)) throw new Error("Invalid storage key");
    return full;
  }
  async put(key: string, data: Buffer) {
    const full = this.resolve(key);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, encrypt(data), { mode: 0o600 });
  }
  async get(key: string) {
    return decrypt(await fs.readFile(this.resolve(key)));
  }
}

class S3Storage implements Storage {
  private client: S3Client;
  private bucket: string;
  constructor() {
    const need = (n: string) => { const v = process.env[n]; if (!v) throw new Error(`Missing environment variable ${n}`); return v; };
    this.bucket = need("S3_BUCKET");
    this.client = new S3Client({
      region: process.env.S3_REGION || "us-east-1",
      endpoint: process.env.S3_ENDPOINT || undefined,
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== "false",
      credentials: { accessKeyId: need("S3_ACCESS_KEY_ID"), secretAccessKey: need("S3_SECRET_ACCESS_KEY") },
    });
  }
  async put(key: string, data: Buffer) {
    checkKey(key);
    await this.client.send(new PutObjectCommand({
      Bucket: this.bucket, Key: key, Body: encrypt(data), ContentType: "application/octet-stream",
    }));
  }
  async get(key: string) {
    checkKey(key);
    const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    if (!res.Body) throw new Error("Stored file is empty");
    return decrypt(Buffer.from(await res.Body.transformToByteArray()));
  }
}

let instance: Storage | undefined;
export function storage(): Storage {
  if (!instance) instance = (process.env.STORAGE_DRIVER || "local") === "s3" ? new S3Storage() : new LocalStorage();
  return instance;
}
/** For tests: forget the cached driver after changing env vars. */
export function resetStorage() { instance = undefined; }
