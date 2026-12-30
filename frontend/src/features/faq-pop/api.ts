import { env } from "@/config/env";
import { apiFetch } from "@/hooks/api/api-fetch";

const FAQ_API = (env.faqApiUrl() || "").replace(/\/$/, "");
const POP_API = (env.popApiUrl() || "").replace(/\/$/, "");
const API_BASE_URL = env.apiBaseUrl().replace(/\/$/, "");

// Set once (and kept in sync) from the signed-in user — see DataProcessingDashboard.tsx, which
// calls this from a useEffect on useGetCurrentUser(). Every POP_API request (reads included) needs
// X-User-Id/X-User-Role or the backend 401s; EventSource can't carry headers, so /dashboard/events
// deliberately stays unauthenticated on the client side (backend keeps that stream open regardless).
let _popUserId: string | undefined;
let _popUserRole: string | undefined;

export function setPopIdentity(userId?: string, role?: string) {
  _popUserId = userId;
  _popUserRole = role;
}

async function popFetch(url: string, options: RequestInit = {}) {
  const headers: Record<string, string> = { ...(options.headers as Record<string, string> | undefined) };
  if (_popUserId) headers["X-User-Id"] = _popUserId;
  if (_popUserRole) headers["X-User-Role"] = _popUserRole;
  return fetch(url, { ...options, headers });
}

async function _handleResponse(res: Response) {
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const body = await res.json();
      if (body.detail) detail = body.detail;
    } catch {
      // ignore parse error
    }
    const err = new Error(detail) as Error & { status?: number };
    // The message alone often doesn't carry the status (the backend's `detail` text replaces the
    // "HTTP {status}" fallback above) — callers that need to distinguish e.g. 409 ("someone else
    // just moved this") from any other failure read `.status`, not the message.
    err.status = res.status;
    throw err;
  }
  // 204 No Content (used by every DELETE in the dashboard API) has no body — res.json() would
  // throw on the empty string.
  if (res.status === 204) return null;
  return res.json();
}

// ---------------------------------------------------------------------------
// FAQ Cluster — file management
// ---------------------------------------------------------------------------

export async function getTree() {
  const res = await fetch(`${FAQ_API}/files/tree`);
  return _handleResponse(res);
}

export function downloadUrl(path: string) {
  return `${FAQ_API}/files/download/${path}`;
}

export function outputDownloadUrl(state: string, district: string, crop: string) {
  return `${FAQ_API}/app/output/${encodeURIComponent(state)}/${encodeURIComponent(district)}/${encodeURIComponent(crop)}`;
}

export async function deleteFile(path: string) {
  const res = await fetch(`${FAQ_API}/files/${path}`, { method: "DELETE" });
  return _handleResponse(res);
}

export async function renameFile(fromPath: string, toPath: string) {
  const res = await fetch(`${FAQ_API}/files/rename/${fromPath}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: toPath }),
  });
  return _handleResponse(res);
}

export async function deleteFolder(path: string) {
  const res = await fetch(`${FAQ_API}/folders/${path}`, { method: "DELETE" });
  return _handleResponse(res);
}

export async function createFolder(path: string) {
  const res = await fetch(`${FAQ_API}/files/folders`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path }),
  });
  return _handleResponse(res);
}

const _CHUNK_SIZE = 800 * 1024;

async function _uploadChunked(
  file: File,
  dest: string,
  chunkEndpoint: string,
  onProgress?: (pct: number) => void,
) {
  const totalChunks = Math.ceil(file.size / _CHUNK_SIZE);
  const uploadId = crypto.randomUUID();
  let result;
  for (let i = 0; i < totalChunks; i++) {
    const chunk = file.slice(
      i * _CHUNK_SIZE,
      Math.min((i + 1) * _CHUNK_SIZE, file.size),
    );
    const params = new URLSearchParams({
      upload_id: uploadId,
      chunk_index: String(i),
      total_chunks: String(totalChunks),
      filename: file.name,
      dest: dest || "",
    });
    const res = await fetch(`${chunkEndpoint}?${params}`, {
      method: "POST",
      body: chunk,
      headers: { "Content-Type": "application/octet-stream" },
    });
    result = await _handleResponse(res);
    onProgress?.(Math.round(((i + 1) / totalChunks) * 100));
  }
  return result;
}

export async function uploadFile(
  file: File,
  dest = "",
  onProgress?: (pct: number) => void,
) {
  if (file.size > _CHUNK_SIZE)
    return _uploadChunked(
      file,
      dest,
      `${FAQ_API}/files/upload-chunk`,
      onProgress,
    );
  const fd = new FormData();
  fd.append("file", file);
  const url = dest
    ? `${FAQ_API}/files/upload?dest=${encodeURIComponent(dest)}`
    : `${FAQ_API}/files/upload`;
  const res = await fetch(url, { method: "POST", body: fd });
  const result = await _handleResponse(res);
  onProgress?.(100);
  return result;
}

export async function uploadAuditedFile(
  file: File,
  state: string,
  district: string,
  crop: string,
) {
  const fd = new FormData();
  fd.append("file", file);
  fd.append("state", state);
  fd.append("district", district);
  fd.append("crop", crop);
  const res = await fetch(`${FAQ_API}/files/upload-audited`, {
    method: "POST",
    body: fd,
  });
  return _handleResponse(res);
}

// ---------------------------------------------------------------------------
// FAQ Cluster — pipeline runs
// ---------------------------------------------------------------------------

export async function runPre(body: object) {
  const res = await fetch(`${FAQ_API}/run/pre`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return _handleResponse(res);
}

export async function runPipeline(body: object) {
  const res = await fetch(`${FAQ_API}/run/pipeline`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return _handleResponse(res);
}

export async function runPost(body: object) {
  const res = await fetch(`${FAQ_API}/run/post`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return _handleResponse(res);
}

export async function runFull(body: object) {
  const res = await fetch(`${FAQ_API}/run/full`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return _handleResponse(res);
}

// ---------------------------------------------------------------------------
// FAQ Cluster — app utility
// ---------------------------------------------------------------------------

export async function getNextState(state = "", domains: string[] = [], district = "") {
  const params = new URLSearchParams({ state });
  if (district) params.set("district", district);
  for (const d of domains) params.append("domains", d);
  const res = await fetch(`${FAQ_API}/app/next-state?${params}`);
  return _handleResponse(res);
}

export async function getStateTable() {
  const res = await fetch(`${FAQ_API}/app/state-table`);
  return _handleResponse(res);
}

// ---------------------------------------------------------------------------
// FAQ Cluster — job management
// ---------------------------------------------------------------------------

export async function getJobs() {
  const res = await fetch(`${FAQ_API}/jobs`);
  return _handleResponse(res);
}

export async function getJob(jobId: string) {
  const res = await fetch(`${FAQ_API}/jobs/${jobId}`);
  return _handleResponse(res);
}

export async function deleteJob(jobId: string) {
  const res = await fetch(`${FAQ_API}/jobs/${jobId}`, { method: "DELETE" });
  return _handleResponse(res);
}

export async function stopJob(jobId: string) {
  const res = await fetch(`${FAQ_API}/jobs/${jobId}/stop`, { method: "POST" });
  return _handleResponse(res);
}

// ---------------------------------------------------------------------------
// POP Translation — calls the separate POP server
// ---------------------------------------------------------------------------

export async function getPopStates() {
  const res = await popFetch(`${POP_API}/states`);
  const data = await _handleResponse(res);
  return Array.isArray(data) ? { states: data } : data;
}

export async function getPopCrops(state: string) {
  const res = await fetch(
    `${POP_API}/crops?state=${encodeURIComponent(state)}`,
  );
  const data = await _handleResponse(res);
  return Array.isArray(data) ? { crops: data } : data;
}

export async function getPopDocs(state: string, crop: string) {
  const res = await fetch(
    `${POP_API}/docs?state=${encodeURIComponent(state)}&crop=${encodeURIComponent(crop)}`,
  );
  const data = await _handleResponse(res);
  return Array.isArray(data) ? { docs: data } : data;
}

export async function getPopJob(jobId: string) {
  const res = await popFetch(`${POP_API}/jobs/${jobId}`);
  return _handleResponse(res);
}

export async function stopPopJob(jobId: string) {
  const res = await popFetch(`${POP_API}/jobs/${jobId}/stop`, {
    method: "POST",
  });
  return _handleResponse(res);
}

export async function getPopDataTree() {
  const res = await popFetch(`${POP_API}/data/tree`);
  return _handleResponse(res);
}

export async function getPopOutputTree() {
  const res = await popFetch(`${POP_API}/output/tree`);
  return _handleResponse(res);
}

export async function getPopStateTable() {
  const res = await popFetch(`${POP_API}/state-table`);
  return _handleResponse(res);
}

export async function runPop(body: object) {
  const res = await popFetch(`${POP_API}/run/pop`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return _handleResponse(res);
}

export async function createPopState(state: string) {
  const res = await popFetch(`${POP_API}/state`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ state }),
  });
  return _handleResponse(res);
}

export async function createPopCrop(state: string, crop: string) {
  const res = await popFetch(`${POP_API}/crop`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ state, crop }),
  });
  return _handleResponse(res);
}

export async function uploadPopDoc(file: File, state: string, crop: string) {
  const fd = new FormData();
  fd.append("file", file);
  fd.append("state", state);
  fd.append("crop", crop);
  const res = await popFetch(`${POP_API}/upload-doc`, {
    method: "POST",
    body: fd,
  });
  return _handleResponse(res);
}

export async function deletePopDoc(
  state: string,
  crop: string,
  docName: string,
) {
  const params = new URLSearchParams({ state, crop, doc_name: docName });
  const res = await popFetch(`${POP_API}/doc?${params}`, {
    method: "DELETE",
  });
  return _handleResponse(res);
}

export async function deleteEmptyPopCrop(state: string, crop: string) {
  const params = new URLSearchParams({ state, crop });
  const res = await popFetch(`${POP_API}/crop?${params}`, {
    method: "DELETE",
  });
  return _handleResponse(res);
}

export async function deleteEmptyPopState(state: string) {
  const params = new URLSearchParams({ state });
  const res = await popFetch(`${POP_API}/state?${params}`, {
    method: "DELETE",
  });
  return _handleResponse(res);
}

export function popDownloadUrl(path: string) {
  return `${POP_API}/download/${path}`;
}

export function popOutputDownloadUrl(
  state: string,
  crop: string,
  docName: string,
) {
  const params = new URLSearchParams({ state, crop, doc_name: docName });
  return `${POP_API}/output?${params}`;
}

export async function uploadPopFile(
  file: File,
  dest = "",
  onProgress?: (pct: number) => void,
) {
  if (file.size > _CHUNK_SIZE)
    return _uploadChunked(
      file,
      dest,
      `${POP_API}/upload-chunk`,
      onProgress,
    );
  const fd = new FormData();
  fd.append("file", file);
  const url = dest
    ? `${POP_API}/upload?dest=${encodeURIComponent(dest)}`
    : `${POP_API}/upload`;
  const res = await fetch(url, { method: "POST", body: fd });
  const result = await _handleResponse(res);
  onProgress?.(100);
  return result;
}

export async function deletePopFile(path: string) {
  const res = await popFetch(`${POP_API}/files/${path}`, {
    method: "DELETE",
  });
  return _handleResponse(res);
}

export async function deletePopFolder(path: string) {
  const res = await popFetch(`${POP_API}/folders/${path}`, {
    method: "DELETE",
  });
  return _handleResponse(res);
}

export async function uploadPopAuditedFile(
  file: File,
  state: string,
  crop: string,
  docName: string,
) {
  const fd = new FormData();
  fd.append("file", file);
  fd.append("state", state);
  fd.append("crop", crop);
  fd.append("doc_name", docName);
  const res = await popFetch(`${POP_API}/upload-audited`, {
    method: "POST",
    body: fd,
  });
  return _handleResponse(res);
}

// ---------------------------------------------------------------------------
// Document Management — /dashboard routes on the same POP server
//
// Verified against docs/first_render_frontend.md (backend branch `first_render`) — a different
// schema than the old POP-Translation Postgres backend docs/dashboard_frontend_plan.md described
// (Mongo ObjectId ids, placements vs. documents, PATCH-routes-itself, etc.). Don't cross-check
// anything here against that old doc, it explicitly no longer applies.
// ---------------------------------------------------------------------------

const PAGE_SIZE = 100;

// Multiple selected values for one filter key are joined into a single comma-separated value
// (`filter[state]=Karnataka,Kerala`) rather than sent as repeated `filter[state]=` params —
// confirmed by the backend: Starlette was keeping only the last of several repeated query params,
// which is why a multi-select only ever narrowed to the last selection. `filter[key]=A,B` now
// works on every key (a single selection still sends one plain value, unaffected either way).
// `sort`: "translated_at" | "-translated_at" | "reviewed_at" | "-reviewed_at" (the only sortable
// fields) — "-" is newest first. Documents with no value sort last in both directions. Omitted or
// "" means the default (newest-created first). Anything else is 400.
function _buildListParams(page: number, filters: Record<string, string[]>, sort = "") {
  const params = new URLSearchParams({
    page: String(page),
    page_size: String(PAGE_SIZE),
  });
  for (const [key, values] of Object.entries(filters || {})) {
    const clean = (values || []).filter((v) => v !== "" && v != null);
    if (clean.length > 0) {
      // domain is "has ANY of these", joined by "|" (whole names, which may themselves contain
      // commas, e.g. "Credit, Loan and Insurance") — every other filter key keeps the "," OR-join.
      params.set(`filter[${key}]`, clean.join(key === "domain" ? "|" : ","));
    }
  }
  if (sort) params.set("sort", sort);
  return params;
}

// A row arrives with its document already joined (state/crop/language/translation_status/etc.
// are plain fields, not a second request) — see MainTable.tsx.
export async function getDashboardDocuments(
  page = 1,
  filters: Record<string, string[]> = {},
  sort = "",
) {
  const params = _buildListParams(page, filters, sort);
  const res = await popFetch(`${POP_API}/dashboard/documents?${params}`);
  return _handleResponse(res);
}

export async function getDashboardDocument(id: string) {
  const res = await popFetch(`${POP_API}/dashboard/documents/${id}`);
  return _handleResponse(res);
}

// The document's OTHER placements (this row excluded).
export async function getDocumentSiblings(id: string) {
  const res = await popFetch(`${POP_API}/dashboard/documents/${id}/siblings`);
  return _handleResponse(res);
}

// PATCH routes itself server-side — send any mix of a placement field (state, crop) and document
// fields (season, language, ...) in one call; the backend decides where each lands. `language` is
// validated against GET /languages (400 on an unknown code) and stamps language_source: "manual".
export async function updateDashboardDocument(
  id: string,
  fields: Record<string, unknown>,
) {
  const res = await popFetch(`${POP_API}/dashboard/documents/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(fields),
  });
  return _handleResponse(res);
}

// Removes the PLACEMENT only — never the document, even on its last placement. Its metadata and
// any translation survive.
export async function deleteDashboardDocument(id: string) {
  const res = await popFetch(`${POP_API}/dashboard/documents/${id}`, {
    method: "DELETE",
  });
  return _handleResponse(res);
}

// {documents, files, states, crops, translated, reviewed} — `documents` means placements,
// `files` means documents. The raw key names read backwards; label them for humans on display.
export async function getStats() {
  const res = await popFetch(`${POP_API}/dashboard/stats`);
  return _handleResponse(res);
}

// One row per document (not per placement) — the "Documents tab" counterpart of
// getDashboardDocuments. Real server-side pagination; don't build this by de-duplicating the
// main table client-side (a page of placements collapses to an unpredictable document count).
export async function getDashboardUniqueDocuments(
  page = 1,
  filters: Record<string, string[]> = {},
  sort = "",
) {
  const params = _buildListParams(page, filters, sort);
  const res = await popFetch(`${POP_API}/dashboard/unique-documents?${params}`);
  return _handleResponse(res);
}

export async function getDashboardUniqueDocument(id: string) {
  const res = await popFetch(`${POP_API}/dashboard/unique-documents/${id}`);
  return _handleResponse(res);
}

// Also accepts { representative_file_id } to re-anchor onto a different physical copy from
// duplicate_links — 400 unless that file is one of this document's own copies.
export async function updateDashboardUniqueDocument(
  id: string,
  fields: Record<string, unknown>,
) {
  const res = await popFetch(`${POP_API}/dashboard/unique-documents/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(fields),
  });
  return _handleResponse(res);
}

// Real cascade delete — NOT the placement-only semantics of deleteDashboardDocument. Removes the
// document, every one of its placements, and every file it owns (each duplicate_links copy, the
// translation, the review) from WorkDrive too. Zoho moves deleted files to trash rather than
// purging them, so this is recoverable from WorkDrive's own trash — but nothing in this dashboard
// can undo it, so the caller must confirm with real numbers (placement_count,
// duplicate_links.length) before calling this, not just a generic "are you sure?".
// 409 if a translation job for the document is queued/running (cancel it first). 502 if WorkDrive
// refuses to delete a file — files are removed before any database row, so a 502 here leaves the
// database exactly as it was and the call is safely retryable.
export async function deleteDashboardUniqueDocument(id: string) {
  const res = await popFetch(`${POP_API}/dashboard/unique-documents/${id}`, {
    method: "DELETE",
  });
  return _handleResponse(res);
}

// Every row using this document.
export async function getUniqueDocumentPlacements(id: string) {
  const res = await popFetch(`${POP_API}/dashboard/unique-documents/${id}/placements`);
  return _handleResponse(res);
}

// Files an EXISTING document under another state/folder (2026-10-05) — no new file, no new
// duplicate_links entry; the new row just reuses the document's anchor copy. `id` accepts the
// unique document's own ObjectId (what we always have here), ANNAM_#####, a placement ObjectId, or
// POP_#####. `body` is exactly one of `{state_id, crop_id}` / `{state_id, organization_id}` — never
// both, never neither, and never district_id/kvk_id (those are document-level fields now,
// 2026-10-06 — set via updateDashboardUniqueDocument, not through a placement). Returns a
// DocumentOut — a MAIN TABLE (placement-level) row, NOT a
// UniqueDocumentOut, so don't push the result into a unique-documents list; it belongs in a
// placements list (e.g. DocumentDetailModal's). 409 if the document is already filed under that
// exact state+folder, with the existing row named in the message — surface `err.message` as-is.
export async function addDocumentPlacement(
  id: string,
  body: { state_id: string; crop_id?: string; organization_id?: string },
) {
  const res = await popFetch(`${POP_API}/dashboard/unique-documents/${id}/placements`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return _handleResponse(res);
}

// Absorbs the documents in `absorb` (ANNAM_ ids or ObjectId hex) into `id`. Per placement: if the
// survivor is already filed in that state+folder the absorbed row is dropped, otherwise it moves
// to the survivor keeping its own POP id. All of the absorbed documents' files stay in WorkDrive
// and join the survivor's duplicate_links; translation/review move to the survivor only if it had
// neither (otherwise those files go to WorkDrive trash — see `not_trashed` on the response). The
// absorbed documents are deleted. 409s if the survivor or any absorbed id has a translation job
// queued/running (detail names the busy ANNAM id).
export async function mergeUniqueDocuments(id: string, absorb: string[], mergedBy?: string) {
  const res = await popFetch(`${POP_API}/dashboard/unique-documents/${id}/merge`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ absorb, merged_by: mergedBy }),
  });
  return _handleResponse(res);
}

// Trashes one physical copy from WorkDrive and removes its duplicate_links entry. 400 on the
// anchor (zoho_file_id === representative_file_id) — hide the delete icon there, don't rely on
// this. 502 means WorkDrive refused and nothing was removed (retryable). Returns the updated
// document (same shape as getDashboardUniqueDocument).
export async function deleteDuplicateLink(id: string, zohoFileId: string) {
  const res = await popFetch(
    `${POP_API}/dashboard/unique-documents/${id}/duplicate-links/${zohoFileId}`,
    { method: "DELETE" },
  );
  return _handleResponse(res);
}

// Splits a merged-in group (identified by its duplicate_links `merged_document` value) back out
// into its own new document — new ANNAM id, first link becomes its anchor, copies this document's
// metadata, no placements, not translated. Nothing in WorkDrive moves; placements/translation stay
// on `id`. 201 returns the new document. 404 = no such group (already unlinked). 409 = unlinked by
// someone else at the same moment.
export async function unlinkMergedGroup(id: string, mergedDocument: string) {
  const res = await popFetch(`${POP_API}/dashboard/unique-documents/${id}/unlink`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ merged_document: mergedDocument }),
  });
  return _handleResponse(res);
}

// Always returns { document_id, candidates: [], note } today — the chunk-match algorithm isn't
// connected yet. Show `note` verbatim rather than "no duplicates found", which would be false.
export async function findDuplicatesForRow(rowId: string) {
  const res = await popFetch(`${POP_API}/dashboard/documents/${rowId}/find-duplicates`, {
    method: "POST",
  });
  return _handleResponse(res);
}

export async function findDuplicatesForDocument(id: string) {
  const res = await popFetch(`${POP_API}/dashboard/unique-documents/${id}/find-duplicates`, {
    method: "POST",
  });
  return _handleResponse(res);
}

// Every entry now carries an `id` too (2026-09-15) — states also gained PATCH (rename)/merge/
// DELETE, same shape as organizations below, but no management UI for that exists yet (not asked
// for beyond the Folder-dropdown work this comment sits next to).
export async function getDashboardStates() {
  const res = await popFetch(`${POP_API}/dashboard/states`);
  return _handleResponse(res);
}

// `state_id` narrows to crops actually used in that state. Crops are now READ-ONLY (2026-09-15) —
// they come from a crop master another application maintains; POST/PATCH/merge/DELETE on /crops
// all 403. There is no createDashboardCrop anymore — don't add one back. Vocabulary is matched by
// id only now (2026-10-05 backend change) — `?state=<name>` is ignored server-side, so this takes
// an id, not a name.
export async function getDashboardCrops(stateId?: string) {
  const qs = stateId ? `?state_id=${encodeURIComponent(stateId)}` : "";
  const res = await popFetch(`${POP_API}/dashboard/crops${qs}`);
  return _handleResponse(res);
}

// Organisations (ICAR institutes, ministries, groupings like "General"/"Pulses") — the other half
// of what a placement's Folder can be, alongside a crop. Unlike crops, these are ours: fully
// editable, same shape as states (POST idempotent-creates, PATCH renames, merge, DELETE).
export async function getDashboardOrganizations(stateId?: string) {
  const qs = stateId ? `?state_id=${encodeURIComponent(stateId)}` : "";
  const res = await popFetch(`${POP_API}/dashboard/organizations${qs}`);
  return _handleResponse(res);
}

// District/KVK — placement-level fields, id-referenced like state/crop. Synced from the official
// LGD registry (2026-10-02) — districts narrow by PARENT (`state_id`), KVKs narrow by their own
// parent (`district_id`, NOT state_id — a KVK belongs to one district, not directly to a state,
// even though every KVK row also carries a `state_id` for convenience). Omitting the id entirely
// returns the FULL list (823 districts / 1,550 KVKs) — the right call for a column filter, which
// already has its own search and isn't trying to replicate the form's state→district→KVK cascade.
// States/districts/KVKs are now read-only (synced data) — POST/PATCH/merge/DELETE all 403.
export async function getDashboardDistricts(stateId?: string) {
  const qs = stateId ? `?state_id=${encodeURIComponent(stateId)}` : "";
  const res = await popFetch(`${POP_API}/dashboard/districts${qs}`);
  return _handleResponse(res);
}

export async function getDashboardKvks(districtId?: string) {
  const qs = districtId ? `?district_id=${encodeURIComponent(districtId)}` : "";
  const res = await popFetch(`${POP_API}/dashboard/kvks${qs}`);
  return _handleResponse(res);
}

export async function createDashboardState(name: string) {
  const res = await popFetch(`${POP_API}/dashboard/states`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  return _handleResponse(res);
}

export async function createDashboardOrganization(name: string) {
  const res = await popFetch(`${POP_API}/dashboard/organizations`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  return _handleResponse(res);
}

// A placement's Folder is either a crop or an organization — which options make sense depends on
// Advisory Type (Comprehensive/Crop Advisory → crops only, Non-Crop Advisory → organizations only,
// General/blank/anything unrecognized → both). Don't reimplement that rule client-side beyond this
// fallback: GET /dashboard/folders does it server-side and returns [{id, name, kind,
// document_count}] pre-filtered. `state_id` narrows to folders actually used there, same as
// getDashboardCrops/getDashboardOrganizations — leave it out for the full, unscoped vocabulary
// (needed when the caller wants to pick a folder nobody has used under that state yet, e.g. filing
// a new placement).
//
// /folders isn't deployed yet as of 2026-09-15 (404 until the next image) — falls back to fetching
// /crops and/or /organizations directly and tagging each with its `kind`, applying the same
// Comprehensive/Crop Advisory/Non-Crop Advisory/General classification locally. Once /folders is
// live this fallback simply never triggers (no need to remove it).
export async function getDashboardFolders(advisoryType?: string, stateId?: string) {
  const params = new URLSearchParams();
  if (advisoryType) params.set("advisory_type", advisoryType);
  if (stateId) params.set("state_id", stateId);
  const qs = params.toString();
  const res = await popFetch(`${POP_API}/dashboard/folders${qs ? `?${qs}` : ""}`);
  if (res.status === 404) return _folderFallback(advisoryType, stateId);
  return _handleResponse(res);
}

function _classifyAdvisoryType(advisoryType?: string): "crop" | "organization" | "both" {
  // Matched on letters only, per the backend ("Crop Advisory" === "crop-advisory") — so strip
  // everything else before comparing, same tolerance the server applies.
  const norm = (advisoryType || "").toLowerCase().replace(/[^a-z]/g, "");
  if (norm === "comprehensive" || norm === "cropadvisory") return "crop";
  if (norm === "noncropadvisory") return "organization";
  return "both"; // "general", blank, or anything unrecognized
}

async function _folderFallback(advisoryType?: string, state?: string) {
  const which = _classifyAdvisoryType(advisoryType);
  const [crops, orgs] = await Promise.all([
    which !== "organization" ? getDashboardCrops(state) : Promise.resolve([]),
    which !== "crop" ? getDashboardOrganizations(state) : Promise.resolve([]),
  ]);
  return [
    ...(crops || []).map((c: any) => ({ ...c, kind: "crop" })),
    ...(orgs || []).map((o: any) => ({ ...o, kind: "organization" })),
  ];
}

// 14 tessdata languages + non_english — the only valid source for a language dropdown, don't
// hardcode a list client-side.
export async function getDashboardLanguages() {
  const res = await popFetch(`${POP_API}/dashboard/languages`);
  return _handleResponse(res);
}

// The 19 allowed domain names — the only valid source for the Domain multi-select, don't hardcode
// a list client-side (fields.ts's DOMAIN_OPTIONS_FALLBACK is only a brief pre-fetch placeholder).
export async function getDashboardDomains(): Promise<string[]> {
  const res = await popFetch(`${POP_API}/dashboard/domains`);
  return (await _handleResponse(res)) || [];
}

// Backs the Uploaded By / Translated By / Reviewed By column filter dropdowns
// (UniqueDocumentsTable.tsx's filterType: "users" columns) — distinct, non-empty values actually
// present on documents, sorted A-Z ignoring case. NOT the reviewer-system's user list (that was
// tried first, but uploaded_by is filled from Zoho's "created by" on all 8,748 staging docs, and
// most of those names aren't reviewer-system users at all — the dropdown has to be sourced from
// the data itself). Every caller treats a failure here as non-fatal and falls back to a free-text
// filter box (see the "users" branch in UniqueDocumentsTable.tsx).
export async function getDashboardUploadedByOptions(): Promise<string[]> {
  const res = await popFetch(`${POP_API}/dashboard/uploaded-by`);
  return (await _handleResponse(res)) || [];
}
export async function getDashboardTranslatedByOptions(): Promise<string[]> {
  const res = await popFetch(`${POP_API}/dashboard/translated-by`);
  return (await _handleResponse(res)) || [];
}
export async function getDashboardReviewedByOptions(): Promise<string[]> {
  const res = await popFetch(`${POP_API}/dashboard/reviewed-by`);
  return (await _handleResponse(res)) || [];
}
export async function getDashboardApprovedByApproverOptions(): Promise<string[]> {
  const res = await popFetch(`${POP_API}/dashboard/approved-by-approver`);
  return (await _handleResponse(res)) || [];
}
export async function getDashboardApprovedByAdminOptions(): Promise<string[]> {
  const res = await popFetch(`${POP_API}/dashboard/approved-by-admin`);
  return (await _handleResponse(res)) || [];
}

// `placements` is the per-state folder-group shape: [{state_id, crop_ids: [...],
// organization_ids: [...]}, ...] — sent as placements_json. Each group needs at least one id
// across the two lists; AddDocumentForm.tsx resolves its Folder picks (crop or organization) into
// these before calling this. District/KVK are NOT placement fields (moved to the document itself,
// 2026-10-06) — a group carrying either now 400s ("not a placement field any more"), so they're
// passed via `fields` as plain `district_id`/`kvk_id` form fields instead, same as `language`.
export async function uploadDashboardDocument(
  file: File,
  fields: Record<string, unknown>,
  placements: { state_id: string; crop_ids?: string[]; organization_ids?: string[] }[],
  language: string,
) {
  const fd = new FormData();
  fd.append("file", file);
  fd.append("placements_json", JSON.stringify(placements));
  fd.append("language", language);
  // domain is sent separately as "domain_json", a JSON-encoded array string — plain "domain" would
  // break on names that themselves contain commas (e.g. "Credit, Loan and Insurance"). Omitted
  // entirely when empty, same as every other blank field below.
  const { domain, ...rest } = fields || {};
  if (Array.isArray(domain) && domain.length > 0) {
    fd.append("domain_json", JSON.stringify(domain));
  }
  for (const [key, value] of Object.entries(rest)) {
    if (value !== "" && value != null) fd.append(key, value as string);
  }
  const res = await popFetch(`${POP_API}/dashboard/uploads`, {
    method: "POST",
    body: fd,
  });
  return _handleResponse(res);
}

// Queues the upload on OUR OWN backend instead of posting straight to PoP — the browser's
// connection only has to survive "upload bytes to our Cloud Run instance, write to Mongo
// GridFS" (fast, same infra, no Tailscale hop), not the full forward through PoP's slow/flaky
// tailnet link, which is what caused the earlier 503s on large files. Our backend forwards it to
// PoP in the background (see backend/src/modules/popUploads) and retries once on failure.
// Throws (via apiFetch, err.message only — no err.status, unlike the popFetch helpers below)
// when a synchronous duplicate check (our own pending queue, or PoP's live queue) finds a match
// and refuses the upload outright.
export async function submitPendingUpload(
  file: File,
  fields: Record<string, unknown>,
  placements: { state_id: string; crop_ids?: string[]; organization_ids?: string[] }[],
  language: string,
): Promise<{ id: string; status: "received"; warning?: string }> {
  const fd = new FormData();
  fd.append("file", file);
  fd.append("fields_json", JSON.stringify(fields || {}));
  fd.append("placements_json", JSON.stringify(placements));
  fd.append("language", language);
  const res = await apiFetch<{ id: string; status: "received"; warning?: string }>(
    `${API_BASE_URL}/pop-uploads`,
    { method: "POST", body: fd },
  );
  return res as { id: string; status: "received"; warning?: string };
}

export interface PendingPopUpload {
  id: string;
  filename: string;
  status: "received" | "processing" | "succeeded" | "failed";
  error?: string | null;
  createdAt: string;
}

// This caller's own not-yet-forwarded uploads — fetched on demand (Pending tab opened, or a
// manual refresh), same as the History tab, not polled/pushed. Once an item reaches `succeeded`
// it stops showing up here at all (our backend deletes the pending doc's GridFS bytes and it
// becomes a real item in PoP's own queue instead) — refresh the main Queue to see it there.
export async function getPendingUploads(): Promise<PendingPopUpload[]> {
  const res = await apiFetch<PendingPopUpload[]>(`${API_BASE_URL}/pop-uploads`);
  return res || [];
}

// Not explicitly re-documented in docs/first_render_frontend.md (only `GET /uploads/{id}`
// polling is shown there) — kept as a carried-over assumption since the multi-item Upload Queue
// panel has no other data source and nothing suggests this list endpoint went away.
export async function getDashboardUploads() {
  const res = await popFetch(`${POP_API}/dashboard/uploads`);
  return _handleResponse(res);
}

// Read-only, newest first — finished uploads (moved server-side to pop_upload_trail once an
// add/new resolves), same UploadQueueItemOut shape as getDashboardUploads but with `actions`
// always empty and created_document_id/created_row_ids filled in. Who sees what is decided
// server-side (uploader, upload approver, or admin who acted on it) — no client-side filtering.
export async function getDashboardUploadsHistory() {
  const res = await popFetch(`${POP_API}/dashboard/uploads/history`);
  return _handleResponse(res);
}

export async function getDashboardUpload(id: string) {
  const res = await popFetch(`${POP_API}/dashboard/uploads/${id}`);
  return _handleResponse(res);
}

export async function cancelDashboardUpload(id: string) {
  const res = await popFetch(`${POP_API}/dashboard/uploads/${id}`, {
    method: "DELETE",
  });
  return _handleResponse(res);
}

// Every upload lands at awaiting_review with up to 3 ranked `candidates`, each carrying its own
// can_add/can_create_new/new_placements. `documentId` picks which candidate this is ("this IS the
// matched document") — may be omitted only when there's exactly one candidate. Links the new
// placement(s) onto it and removes the item from the queue. 409 if that candidate can't be added.
export async function addUploadToMatch(id: string, documentId?: string, approvedBy?: string) {
  const body: Record<string, string> = {};
  if (documentId) body.document_id = documentId;
  if (approvedBy) body.approved_by = approvedBy;
  const res = await popFetch(`${POP_API}/dashboard/uploads/${id}/add`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return _handleResponse(res);
}

export async function addUploadAsNew(id: string, approvedBy?: string) {
  // "This is actually a different document" (or there was no candidate at all) — creates it as
  // its own document. Async — a real Zoho upload happens server-side — keep polling
  // getDashboardUploads()/getDashboardUpload(id) until the item disappears (succeeded) or shows
  // status: "failed". 409 if the top candidate is an exact sha match (can_create_new: false).
  const res = await popFetch(`${POP_API}/dashboard/uploads/${id}/new`, {
    method: "POST",
    ...(approvedBy
      ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ approved_by: approvedBy }) }
      : {}),
  });
  return _handleResponse(res);
}

export async function cancelPendingDuplicateUpload(id: string) {
  // "Discard" — nothing linked or created, any matched document untouched. 204.
  const res = await popFetch(`${POP_API}/dashboard/uploads/${id}/cancel`, {
    method: "POST",
  });
  return _handleResponse(res);
}

// Edit the upload's own submitted fields/placements while it's still in the queue (approver or
// admin stage, whoever actions.can_edit is true for) — any subset: language, placements, district_id,
// kvk_id, format_original, metadata fields as in the upload form (never uploaded_by). Candidates are
// recomputed server-side after the edit.
export async function updateDashboardUpload(id: string, fields: Record<string, unknown>) {
  const res = await popFetch(`${POP_API}/dashboard/uploads/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(fields),
  });
  return _handleResponse(res);
}

// Upload approver action: moves an expert's upload from stage "approver" to "admin".
export async function approveDashboardUpload(id: string, approvedBy?: string) {
  const res = await popFetch(`${POP_API}/dashboard/uploads/${id}/approve`, {
    method: "POST",
    ...(approvedBy
      ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ approved_by: approvedBy }) }
      : {}),
  });
  return _handleResponse(res);
}

// Decline with a required, non-empty note. From "approver" stage this sends it back to the
// uploading expert (stage "expert", shows approver_note); from "admin" stage it sends it back to
// the approvers (stage "approver", shows admin_note).
export async function declineDashboardUpload(id: string, note: string) {
  const res = await popFetch(`${POP_API}/dashboard/uploads/${id}/decline`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ note }),
  });
  return _handleResponse(res);
}

// The uploader sending their declined upload (stage "expert", status awaiting_review) back to the
// approvers — offered whenever actions.can_resubmit is true. No body; approver_note/admin_note
// stay on the item so the approver can see what they asked for. 404 if the caller can't see it,
// 403 if it's not at the expert stage / not theirs, 409 if someone else acted first (refetch).
export async function resubmitDashboardUpload(id: string) {
  const res = await popFetch(`${POP_API}/dashboard/uploads/${id}/resubmit`, {
    method: "POST",
  });
  return _handleResponse(res);
}

// The uploader removing an item that was returned to them (stage "expert" only) — same DELETE
// route as cancelDashboardUpload/admin-discard, kept as a separate export so call sites read the
// intent (Remove vs. Discard) even though the request is identical.
export async function removeDashboardUpload(id: string) {
  const res = await popFetch(`${POP_API}/dashboard/uploads/${id}`, {
    method: "DELETE",
  });
  return _handleResponse(res);
}

// The uploaded file itself (inline), for the queue row's eye/preview toggle — identity-checked
// like every other POP_API call, so it has to go through popFetch and come back as a blob the
// caller turns into a local object URL (and revokes when the preview closes).
export async function getDashboardUploadFileBlob(id: string): Promise<Blob> {
  const res = await popFetch(`${POP_API}/dashboard/uploads/${id}/file`);
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const body = await res.json();
      if (body.detail) detail = body.detail;
    } catch {
      // ignore parse error
    }
    const err = new Error(detail) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return res.blob();
}

// GET /dashboard/me -> {user_id, role, is_admin, can_edit, can_approve_uploads, can_translate}.
// Gate the whole UI off this, not off currentUser.role directly — is_admin/can_edit/
// can_approve_uploads/can_translate already encode the edit-list/upload-list membership the
// backend tracks, which a raw role string can't.
export interface DashboardMe {
  user_id: string;
  role: string;
  is_admin: boolean;
  can_edit: boolean;
  can_approve_uploads: boolean;
  can_translate: boolean;
}

export async function getDashboardMe(): Promise<DashboardMe> {
  const res = await popFetch(`${POP_API}/dashboard/me`);
  return _handleResponse(res);
}

// User Management (admin-only) — two independent lists, a user can be in both. `name`/`email` are
// sent on add because the POP backend can't read agriai.users in production and stores them only
// for display.
export interface UserManagementEntry {
  user_id: string;
  name: string;
  email: string;
  added_by: string;
  added_at: string;
}

export async function getUserManagementList(list: "edit" | "upload"): Promise<UserManagementEntry[]> {
  const res = await popFetch(`${POP_API}/dashboard/user-management/${list}`);
  return (await _handleResponse(res)) || [];
}

export async function addUserManagementEntry(
  list: "edit" | "upload",
  entry: { user_id: string; name: string; email: string },
) {
  const res = await popFetch(`${POP_API}/dashboard/user-management/${list}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(entry),
  });
  return _handleResponse(res);
}

export async function removeUserManagementEntry(list: "edit" | "upload", userId: string) {
  const res = await popFetch(`${POP_API}/dashboard/user-management/${list}/${userId}`, {
    method: "DELETE",
  });
  return _handleResponse(res);
}

// No status param = active jobs only (queued/running) — the live queue view. ?status=done/failed/
// cancelled for history.
export async function getDashboardTranslationJobs(status?: string) {
  const qs = status ? `?status=${encodeURIComponent(status)}` : "";
  const res = await popFetch(`${POP_API}/dashboard/translation-jobs${qs}`);
  return _handleResponse(res);
}

export async function cancelDashboardTranslationJob(jobId: string) {
  const res = await popFetch(`${POP_API}/dashboard/translation-jobs/${jobId}/cancel`, {
    method: "POST",
  });
  return _handleResponse(res);
}

// Removes a finished job row from the queue view only — does NOT touch the document
// (translation_status/translation_file_id are untouched, the queue is just a view of what's
// running). 409 for queued/running ("cancel it first") — cancel, then remove once it shows
// done/failed/cancelled.
export async function deleteDashboardTranslationJob(jobId: string) {
  const res = await popFetch(`${POP_API}/dashboard/translation-jobs/${jobId}`, {
    method: "DELETE",
  });
  return _handleResponse(res);
}

// Translate mode: "normal" (default, page-by-page) | "flex" (page-by-page, slower per page) |
// "batch" (handed to Google as one batch job, can take up to 24h). Omitting mode means "normal".
// `pipeline`: 1 = our OCR transcribes each page, then Gemini translates it (any mode); 0 = Bodhan's
// OCR and translation (normal mode only — 400 with flex/batch). Always sent, including on a restart.
export type TranslateMode = "normal" | "flex" | "batch";
// Gemini model for pipeline 1's translation call. Omitted = PoP's own default (gemini-3.8-flash);
// anything outside this list is a 422. Pipeline 0 has a single model, so none is sent.
export const TRANSLATE_MODELS = [
  "gemini-3.1-pro-preview",
  "gemini-3.1-flash-lite",
  "gemini-3.5-flash-lite",
  "gemini-3.8-flash",
] as const;
export type TranslateModel = (typeof TRANSLATE_MODELS)[number];

// The JSON body of a translate start. The mode and model settings are saved in the browser and
// belong to pipeline 1, so for pipeline 0 they are left behind here, whichever button was used.
export function translateRequestBody(
  translatedBy?: string,
  mode?: TranslateMode,
  pipeline?: 0 | 1,
  model?: TranslateModel,
) {
  if (pipeline === 0) return { translated_by: translatedBy, mode: "normal" as const, pipeline };
  return translatedBy || mode || pipeline != null || model ? { translated_by: translatedBy, mode, pipeline, model } : undefined;
}

// Placement-addressed. Jobs are per DOCUMENT, not per placement — translating from any one of a
// document's placements translates it once, and every sibling placement then shows
// translation_status: "done". `translatedBy` (the signed-in user's display name, sent by the
// caller — see TranslateReviewCell.tsx) is optional and unverified: /api/pop has no auth, so the
// backend just stores whatever name it's given (docs/first_render_frontend.md, "Who translated /
// reviewed, and when").
export async function translateDashboardDocument(
  placementId: string,
  translatedBy?: string,
  mode?: TranslateMode,
  pipeline?: 0 | 1,
  model?: TranslateModel,
) {
  const body = translateRequestBody(translatedBy, mode, pipeline, model);
  const res = await popFetch(`${POP_API}/dashboard/documents/${placementId}/translate`, {
    method: "POST",
    ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  return _handleResponse(res);
}

// Document-addressed equivalent of translateDashboardDocument, for use where no single placement
// is in scope (e.g. the top level of a document detail view).
export async function translateUniqueDocument(id: string, translatedBy?: string, mode?: TranslateMode, pipeline?: 0 | 1, model?: TranslateModel) {
  const body = translateRequestBody(translatedBy, mode, pipeline, model);
  const res = await popFetch(`${POP_API}/dashboard/unique-documents/${id}/translate`, {
    method: "POST",
    ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  return _handleResponse(res);
}

export async function deleteDashboardTranslation(placementId: string) {
  const res = await popFetch(`${POP_API}/dashboard/documents/${placementId}/translation`, {
    method: "DELETE",
  });
  return _handleResponse(res);
}

// Manual translation upload — for when someone already has a translated file (e.g. picked the
// better of two candidates produced elsewhere) rather than running the auto-translate job.
// Multipart, field name "file". Reaches the identical end state the async job does
// (translation_status: "done", translation_file_id + translation_shareable_link set) — the
// download icon already wired for translation lights up with no extra work.
//
// 409 while a job is queued/running for the document — the job would silently overwrite the file
// just attached when it finishes, so the backend refuses rather than let that happen silently;
// the error's `detail` says so and TranslateReviewCell surfaces it with a cancel-job action.
// Replacing an EXISTING translation deletes the superseded WorkDrive file so copies don't pile up
// unreachable (review's upload does NOT do this yet — it still orphans the old file; asymmetric
// on purpose per the backend, not a bug to "fix" here).
export async function uploadDashboardTranslation(placementId: string, file: File, translatedBy?: string) {
  const fd = new FormData();
  fd.append("file", file);
  if (translatedBy) fd.append("translated_by", translatedBy);
  const res = await popFetch(`${POP_API}/dashboard/documents/${placementId}/translation`, {
    method: "POST",
    body: fd,
  });
  return _handleResponse(res);
}

// Document-addressed equivalent, for use where no single placement is in scope (Documents tab,
// Document Detail) — same semantics as translateUniqueDocument vs translateDashboardDocument.
export async function uploadUniqueDocumentTranslation(documentId: string, file: File, translatedBy?: string) {
  const fd = new FormData();
  fd.append("file", file);
  if (translatedBy) fd.append("translated_by", translatedBy);
  const res = await popFetch(`${POP_API}/dashboard/unique-documents/${documentId}/translation`, {
    method: "POST",
    body: fd,
  });
  return _handleResponse(res);
}

// Multipart, a reviewed DOCX. Placement-addressed like translate/delete-translation above.
export async function uploadDashboardReview(placementId: string, file: File, reviewedBy?: string) {
  const fd = new FormData();
  fd.append("file", file);
  if (reviewedBy) fd.append("reviewed_by", reviewedBy);
  const res = await popFetch(`${POP_API}/dashboard/documents/${placementId}/review`, {
    method: "POST",
    body: fd,
  });
  return _handleResponse(res);
}

// The backend proxies a WorkDrive file download through itself with a permissive CORS header
// (Allow-Origin: *), keyed by the file's zoho_file_id — so a browser can fetch() this directly
// with no Zoho CORS problem. FileActionIcons.tsx's Download button uses this whenever a file id
// is available (currently: a document's anchor copy, via its `representative_file_id`).
export function getFileDownloadUrl(fileId: string) {
  return `${POP_API}/dashboard/files/${fileId}/download`;
}

// Named-download endpoints — unlike getFileDownloadUrl, these name the file after the DOCUMENT's
// shareable_name (e.g. "Paddy_KA_2021.pdf" -> "Paddy_KA_2021_translation.docx" / "..._reviewed.docx"
// / plain "Paddy_KA_2021.pdf" for the original), via Content-Disposition (FileActionIcons.tsx reads
// it off the response rather than guessing the name itself). `getOriginalDownloadUrl` mirrors
// translation/review (added 2026-09-29) — confirmed by the backend to support `?inline=1` the same
// way. Translation/review 404 when the document has none yet.
export function getTranslationDownloadUrl(documentId: string, inline = false) {
  return `${POP_API}/dashboard/unique-documents/${documentId}/translation/download${inline ? "?inline=1" : ""}`;
}
export function getReviewDownloadUrl(documentId: string, inline = false) {
  return `${POP_API}/dashboard/unique-documents/${documentId}/review/download${inline ? "?inline=1" : ""}`;
}
export function getOriginalDownloadUrl(documentId: string, inline = false) {
  return `${POP_API}/dashboard/unique-documents/${documentId}/original/download${inline ? "?inline=1" : ""}`;
}

export async function getDashboardConfig() {
  const res = await popFetch(`${POP_API}/dashboard/config`);
  return _handleResponse(res);
}
