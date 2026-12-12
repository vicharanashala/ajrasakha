# MongoDB data migration

`migrate-mongodb-data.js` copies the explicitly listed business collections from source to target. It skips `users`, `crop_master`, `chemical_master`, `districts`, and `states`. Documents retain their `_id` and reference values. Every successful copy receives `migration_done: true` in the target, and the corresponding source document receives the same marker after the target insert succeeds.

The default is a read-only dry run. Configure the connection variables in PowerShell and run from the repository root:

```powershell
$env:SOURCE_DB_URL = 'mongodb+srv://...'
$env:TARGET_DB_URL = 'mongodb+srv://...'
node backend/scripts/migrate-mongodb-data.js
```

The script also accepts `SOURCE_MONGODB_URI` and `TARGET_MONGODB_URI`. The dry run writes a JSON report under `backend/reports/` and makes no database changes.

After reviewing the report, explicitly start the migration with:

```powershell
node backend/scripts/migrate-mongodb-data.js --apply
```

Apply mode records per-document progress in target collection `_migration_manifest`, with a unique source identity, collection, and source `_id` index. A rerun resumes pending documents and reconciles an insert that completed before a process interruption. Existing target documents are never overwritten; an unexpected `_id` conflict is recorded as a failure. If `auditTrails` has any unregistered `_id` overlap, the entire collection is skipped. Reports include failures and actual conflicting IDs. Use `--report=C:\path\to\report.json` to choose a report path.

Apply mode writes to both databases: it inserts into the target first, then sets `migration_done: true` on the matching source document. The marker update never precedes a successful target insert.
