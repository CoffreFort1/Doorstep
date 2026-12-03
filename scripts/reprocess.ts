// Re-reads files the assistant could not read earlier, e.g. scans uploaded
// before OCR (tesseract) was installed on the worker.
//   npm run reprocess
import "./load-env";
import { adminPool, closePools } from "../lib/db";
import { drainJobs } from "../worker/processor";

const r = await adminPool().query(
  `with picked as (
     update documents f set text_status = 'pending', text_error = null
     where f.scan_status = 'clean' and f.deleted_at is null and f.text_status in ('needs_ocr', 'failed')
       and not exists (select 1 from doc_passages p where p.document_id = f.id)
     returning f.id, f.name)
   insert into jobs(kind, payload) select 'process_file', jsonb_build_object('fileId', id) from picked
   returning payload->>'fileId' as id`);
console.log(`Queued ${r.rowCount} file(s) for reading.`);
if (process.argv.includes("--now")) {
  await drainJobs(1000);
  const after = await adminPool().query(
    `select name, text_status from documents where id = any($1::uuid[]) order by name`, [r.rows.map((x) => x.id)]);
  for (const f of after.rows) console.log(`  ${f.text_status.padEnd(10)} ${f.name}`);
}
await closePools();
