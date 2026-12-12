# MongoDB overlap dry run

This script opens read-only connections to the source and target MongoDB databases and inspects only the approved migration collections. It writes a JSON report to `backend/reports/` by default; it does not write to either database.

Set the two connection variables in the shell, then run from the repository root:

```powershell
$env:SOURCE_DB_URL = 'mongodb+srv://...'
$env:TARGET_DB_URL = 'mongodb+srv://...'
node backend/scripts/check-mongodb-overlaps.js
```

The script also accepts `SOURCE_MONGODB_URI` and `TARGET_MONGODB_URI`. Connection strings are never printed. To choose a report path, pass `--report=C:\path\to\report.json`.

The report lists source and target counts, already migrated and pending documents, same-collection `_id` overlaps, non-overlapping source IDs, IDs that would need new ObjectIds, and normalized duplicate user emails. Per the migration decision, if any unregistered `_id` overlap exists in `auditTrails`, the report marks that collection skipped.
