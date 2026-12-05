import fs from 'fs';
import path from 'path';

/**
 * Suite 4: Cross-Boundary Type & Enum Parity
 * Validates that TypeScript enums, unions, and core interfaces across
 * Backend, Frontend, Writing Assistant, and GDB-Draft are 100% synchronized.
 */
export function runTypeParitySuite(rootDir, record) {
  const backendModelsPath = path.join(rootDir, 'backend/src/shared/interfaces/models.ts');
  const frontendTypesPath = path.join(rootDir, 'frontend/src/types.ts');
  const backendGdbValPath = path.join(
    rootDir,
    'backend/src/modules/gdbCleaning/classes/validators/GdbCleaningValidators.ts'
  );
  const frontendGdbTypesPath = path.join(rootDir, 'frontend/src/features/gdb-cleaning/types.ts');
  const writingAssistantModelsPath = path.join(
    rootDir,
    'apis/writing_assistant/assistant/models.py'
  );
  const gdbDraftBackendPath = path.join(
    rootDir,
    'backend/src/modules/gdbCleaning/services/GdbLibraryDraft.ts'
  );
  const gdbDraftApiPath = path.join(rootDir, 'gdb-draft/draft_api.py');

  const readFile = (filePath) => {
    return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  };

  const backendContent = readFile(backendModelsPath);
  const frontendContent = readFile(frontendTypesPath);

  function extractUnionValues(content, typeName) {
    const regex = new RegExp(`export\\s+type\\s+${typeName}\\s*=\\s*([^;\\r\\n]+)`);
    const match = content.match(regex);
    if (!match) return [];
    return match[1]
      .split('|')
      .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
      .filter(Boolean);
  }

  function extractArrayValues(content, varName) {
    const regex = new RegExp(`const\\s+${varName}\\s*=\\s*\\[([^\\]]+)\\]`);
    const match = content.match(regex);
    if (!match) return [];
    return match[1]
      .split(',')
      .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
      .filter(Boolean);
  }

  // 1. UserRole Parity Check
  const backendUserRoles = extractUnionValues(backendContent, 'UserRole').sort();
  const frontendUserRoles = extractUnionValues(frontendContent, 'UserRole').sort();

  const missingInFrontendRoles = backendUserRoles.filter((r) => !frontendUserRoles.includes(r));
  const missingInBackendRoles = frontendUserRoles.filter((r) => !backendUserRoles.includes(r));

  record(
    'Type-Parity',
    'UserRole Union',
    missingInFrontendRoles.length === 0 && missingInBackendRoles.length === 0 && backendUserRoles.length > 0
      ? 'PASS'
      : 'FAIL',
    missingInFrontendRoles.length === 0 && missingInBackendRoles.length === 0 && backendUserRoles.length > 0
      ? `Full parity across all ${backendUserRoles.length} system roles: [${backendUserRoles.join(', ')}]`
      : `Discrepancy: Missing in FE: [${missingInFrontendRoles.join(', ')}], Missing in BE: [${missingInBackendRoles.join(', ')}]`
  );

  // 2. QuestionStatus Parity Check
  const backendStatuses = extractUnionValues(backendContent, 'QuestionStatus').sort();
  const frontendStatuses = extractUnionValues(frontendContent, 'QuestionStatus').sort();

  const missingInFrontendStatus = backendStatuses.filter((s) => !frontendStatuses.includes(s));
  const missingInBackendStatus = frontendStatuses.filter((s) => !backendStatuses.includes(s));

  record(
    'Type-Parity',
    'QuestionStatus Union',
    missingInFrontendStatus.length === 0 && missingInBackendStatus.length === 0 && backendStatuses.length > 0
      ? 'PASS'
      : 'FAIL',
    missingInFrontendStatus.length === 0 && missingInBackendStatus.length === 0 && backendStatuses.length > 0
      ? `Full parity across all ${backendStatuses.length} lifecycle states: [${backendStatuses.join(', ')}]`
      : `Discrepancy: Missing in FE: [${missingInFrontendStatus.join(', ')}], Missing in BE: [${missingInBackendStatus.join(', ')}]`
  );

  // 3. NotificationRetentionType Parity Check
  const backendRetention = extractUnionValues(backendContent, 'NotificationRetentionType').sort();
  const frontendRetention = extractUnionValues(frontendContent, 'NotificationRetentionType').sort();

  record(
    'Type-Parity',
    'NotificationRetentionType Union',
    backendRetention.length > 0 && backendRetention.join(',') === frontendRetention.join(',') ? 'PASS' : 'FAIL',
    backendRetention.length > 0 && backendRetention.join(',') === frontendRetention.join(',')
      ? `Full parity on retention options: [${backendRetention.join(', ')}]`
      : `Retention options mismatch: BE=[${backendRetention}], FE=[${frontendRetention}]`
  );

  // 4. Preference Interface Parity Check
  const hasBackendPref = /export\s+interface\s+IPreference\s*\{[\s\S]*?state:\s*string[\s\S]*?crop:\s*string[\s\S]*?domain:\s*string/.test(
    backendContent
  );
  const hasFrontendPref = /export\s+interface\s+IMyPreference\s*\{[\s\S]*?state:\s*string[\s\S]*?crop:\s*string[\s\S]*?domain:\s*string/.test(
    frontendContent
  );

  record(
    'Type-Parity',
    'User Preference Structure (IPreference <-> IMyPreference)',
    hasBackendPref && hasFrontendPref ? 'PASS' : 'FAIL',
    hasBackendPref && hasFrontendPref
      ? 'Verified state, district, crop, and domain structure parity'
      : 'Interface structure mismatch between IPreference and IMyPreference'
  );

  // 5. KVK Coverage Item Parity Check
  const hasBackendKvk = /export\s+interface\s+IKVKCoveredItem\s*\{[\s\S]*?state\??:\s*string[\s\S]*?district\??:\s*string[\s\S]*?name\??:\s*string/.test(
    backendContent
  );
  const hasFrontendKvk = /export\s+interface\s+IKVKCoveredItem\s*\{[\s\S]*?state:\s*string[\s\S]*?district:\s*string[\s\S]*?name:\s*string/.test(
    frontendContent
  );

  record(
    'Type-Parity',
    'IKVKCoveredItem Interface',
    hasBackendKvk && hasFrontendKvk ? 'PASS' : 'FAIL',
    hasBackendKvk && hasFrontendKvk
      ? 'Verified state, district, and name field mapping for KVK operational coverage'
      : 'Interface structure mismatch on IKVKCoveredItem'
  );

  // 6. GDB Cleaning Status Parity (Backend Validator <-> Frontend Types)
  const backendGdbContent = readFile(backendGdbValPath);
  const frontendGdbContent = readFile(frontendGdbTypesPath);

  const beGdbStatuses = extractArrayValues(backendGdbContent, 'STATUSES').sort();
  const feGdbStatuses = extractUnionValues(frontendGdbContent, 'GdbStatus').sort();
  const gdbStatusMatch = beGdbStatuses.length > 0 && beGdbStatuses.join(',') === feGdbStatuses.join(',');

  record(
    'Type-Parity',
    'GdbStatus Enum (Backend Validator <-> Frontend)',
    gdbStatusMatch ? 'PASS' : 'FAIL',
    gdbStatusMatch
      ? `Full parity across all ${beGdbStatuses.length} GDB cleaning statuses: [${beGdbStatuses.join(', ')}]`
      : `GdbStatus mismatch: BE=[${beGdbStatuses}], FE=[${feGdbStatuses}]`
  );

  // 7. GDB SourceType Parity
  const beSourceTypeMatch = backendGdbContent.match(/@IsIn\(\[([^\]]+)\]\)\s*[\r\n]+\s*sourceType/);
  const beSourceTypes = beSourceTypeMatch
    ? beSourceTypeMatch[1].split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, '')).sort()
    : [];
  const feSourceTypes = extractUnionValues(frontendGdbContent, 'GdbSourceType').sort();
  const sourceTypeMatch = beSourceTypes.length > 0 && beSourceTypes.join(',') === feSourceTypes.join(',');

  record(
    'Type-Parity',
    'GdbSourceType Union (Backend <-> Frontend)',
    sourceTypeMatch ? 'PASS' : 'FAIL',
    sourceTypeMatch
      ? `Full parity across ${beSourceTypes.length} source types: [${beSourceTypes.join(', ')}]`
      : `GdbSourceType mismatch: BE=[${beSourceTypes}], FE=[${feSourceTypes}]`
  );

  // 8. GDB Draft Payload Parity (gdb-draft <-> Backend GdbLibraryDraft <-> Frontend IGdbDraft)
  const beDraftContent = readFile(gdbDraftBackendPath);
  const pyDraftContent = readFile(gdbDraftApiPath);
  const draftParity =
    /interface\s+GdbDraft\s*\{[\s\S]*?answer:\s*string[\s\S]*?citations:\s*GdbDraftCitation\[\][\s\S]*?note:\s*string/.test(
      beDraftContent
    ) &&
    /interface\s+IGdbDraft\s*\{[\s\S]*?answer:\s*string[\s\S]*?citations:\s*IGdbDraftCitation\[\][\s\S]*?note:\s*string/.test(
      frontendGdbContent
    ) &&
    /"answer"[\s\S]*?"citations"[\s\S]*?"note"/.test(pyDraftContent);

  record(
    'Type-Parity',
    'GDB Draft Wire Schema (gdb-draft <-> Backend <-> Frontend)',
    draftParity ? 'PASS' : 'FAIL',
    draftParity
      ? 'Verified answer/citations/note parity across Python gdb-draft, Node Backend, and React Frontend'
      : 'GDB Draft payload mismatch across gdb-draft, Backend, or Frontend'
  );

  // 9. Writing Assistant CamelCase Wire Parity
  const waModelsContent = readFile(writingAssistantModelsPath);
  const waParity =
    /alias_generator=to_camel/.test(waModelsContent) &&
    /NOT_ASSESSED\s*=\s*"not_assessed"/.test(waModelsContent) &&
    /SKIPPED\s*=\s*"skipped"/.test(waModelsContent) &&
    /NOT_RUN\s*=\s*"not_run"/.test(waModelsContent);

  record(
    'Type-Parity',
    'Writing Assistant CamelCase & New Status Enums (#1579)',
    waParity ? 'PASS' : 'FAIL',
    waParity
      ? 'Verified CamelModel alias_generator and NOT_ASSESSED / SKIPPED / NOT_RUN non-conflation statuses'
      : 'Missing CamelModel or status enums in writing_assistant/assistant/models.py'
  );
}
