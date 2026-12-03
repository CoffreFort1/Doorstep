// Test configuration: a separate database and storage folder.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import "../scripts/load-env";

const admin = new URL(process.env.DATABASE_URL_ADMIN || "postgres://postgres@localhost:5432/doorstep");
admin.pathname = "/doorstep_test";
process.env.DATABASE_URL_ADMIN = admin.toString();
const app = new URL(process.env.DATABASE_URL || "postgres://doorstep_app:change-me@localhost:5432/doorstep");
app.pathname = "/doorstep_test";
process.env.DATABASE_URL = app.toString();
process.env.APP_SECRET ||= "test-secret-".padEnd(64, "x");
process.env.STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "doorstep-test-storage-"));
process.env.INLINE_JOBS = "false";
process.env.ANTHROPIC_API_KEY = "";
process.env.RESEND_API_KEY = "";
process.env.REQUIRE_BROKER_MFA = "false";
process.env.REQUIRE_VIRUS_SCAN = "false";
(process.env as Record<string, string>).NODE_ENV = "test";
