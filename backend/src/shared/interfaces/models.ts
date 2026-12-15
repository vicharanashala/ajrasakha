import { ObjectId } from 'mongodb';

export type UserRole = 'admin' | 'moderator' | 'expert' | 'pae_expert' | 'tester'| 'district_coordinator' | 'block_coordinator' | 'village_volunteer' | 'call_agent' | 'gate_keeper' | 'auditor';
export type QuestionStatus = 'open' | 'in-review' | 'closed' | 'delayed' | 're-routed' | 'hold' | 'pae_submitted' | 'draft' | 'pass' | 'duplicate' | 'non_agri' | 'pending' | 'dynamic' | 'queue_progress' | 'auditor_review' | 'dynamic_closed'|'queue_duplicate' | 'duplicate_confirmed' | 'duplicate_closed'
export type Tags = 'dynamic' | 'static_dynamic'
export interface IPreference {
  state: string;
  district?: string;
  crop: string;
  domain: string | string[];
}
export type NotificationRetentionType = '3d' | '1w' | '2w' | '1m' | 'never';
export type UserStatus = 'active' | 'in-active';

/** One question currently held by a moderator. The status is denormalised from the
 *  question document so the cron can decide free/busy without a join. It is kept in
 *  sync whenever the question's status changes (see QuestionRepository) and the whole
 *  entry is pulled when the moderator acts on the question. `source` is the question's
 *  origin, stored for future use (not currently surfaced in the UI). */
export interface IAssignedQuestion {
  questionId: ObjectId | string;
  status: QuestionStatus;
  source?: QuestionSource;
}
export interface IKVKCovered {
  number?: number;
  name?: string[];
}
/** One KVK-covered entry: state, district and KVK name (all Title-Cased). */
export interface IKVKCoveredItem {
  state?: string;
  district?: string;
  name?: string;
}

export interface IUser {
  _id?: string | ObjectId;
  firebaseUID: string;
  email: string;
  firstName: string;
  lastName?: string;
  preference?: IPreference | null;
  reputation_score?: number;
  notifications?: number;
  role: UserRole;
  notificationRetention?: NotificationRetentionType;
  incentive?: number;
  penalty?: number;
  isBlocked?: boolean;
  lastCheckInAt?: Date;
  createdAt?: Date;
  updatedAt?: Date;
  status?: UserStatus;
  special_task_force?: boolean;
  special_task_force_moderator?: boolean;
  avatar?: string;
  mobile?: string;
  university?: string;
  /** KVKs this user covers — one { state, district, name } entry each.
   *  (Legacy records may hold string[] or { number, name[] }.) */
  kvkCovered?: IKVKCoveredItem[] | null;
  isVerified?: boolean;
  isCallAgentActive?: boolean;
  lastAgentActiveAt?: Date;
  Call_centre_manager?: boolean;
  agent?: string; // "not_available" or "agent_1", "agent_2", etc.
  isBusy?: boolean; // true if agent is currently in a call
  currentCallUuid?: string | null; // UUID of the current call being handled
  /** Questions currently assigned to this moderator for review, each stored with its
   *  denormalised status ({ questionId, status }). The cron assigns one question to a
   *  free moderator; manual allocation appends to this array, so a moderator can hold
   *  multiple questions. An entry is pulled when the moderator acts on it (answers/closes)
   *  or when it is manually removed/reassigned. A moderator is "busy" only while holding
   *  at least one entry in a blocking status (in-review / duplicate); entries that are
   *  re-routed (handed to an expert) stay for history but do not block new work. */
  assignedQuestionIds?: IAssignedQuestion[] | null;
  /** Priority-aware workload slots. Each slot can hold at most one question of that priority.
   *  Used by the AssignmentEngineService for priority-based expert allocation. */
  activeWorkload?: {
    high: string | null;
    medium: string | null;
    low: string | null;
  };
  isTrainingUser?: boolean;
  /** Questions assigned to this user for PAE validation (pae_expert only).
   *  Contains question IDs currently assigned for final validation. */
  paeValidationAssigned?: (string | ObjectId)[] | null;
  /** Questions assigned to this user for feedback (auditor/moderator only).
   *  Contains question IDs that need feedback review. */
  feedbacksAssigned?: (string | ObjectId)[] | null;
  /** Whether the user should receive the automated daily activity report email. */
  sendDailyReport?: boolean;
}

export interface IUserAdminEdit {
  firstName: string;
  lastName?: string;
  avatar?: string;
  preference?: IPreference | null;
  mobile?: string;
  university?: string;
  kvkCovered?: IKVKCoveredItem[] | null;
  sendDailyReport?: boolean;
}

export interface IUserRoleHistory {
  _id?: string | ObjectId;
  userId: string | ObjectId;
  role: UserRole;
  from: Date;
  to?: Date | null;
  isVerified?: boolean;
  status?: UserStatus;
  isBlocked?: boolean;
  special_task_force?: boolean;
  special_task_force_moderator?: boolean;
  isTrainingUser?: boolean;
}

export interface IUserHistory {
  roleHistory: IUserRoleHistory[];
  userDetails?: {
    name?: string;
    email: string;
    firstName: string;
    lastName?: string;
    role?: UserRole;
    status?: UserStatus;
    isBlocked?: boolean;
    special_task_force?: boolean;
    isTrainingUser?: boolean,
  };
}

export type IQuestionPriority = 'low' | 'medium' | 'high' | 'critical';

export interface IQuestionMetrics {
  mean_similarity: number;
  std_similarity: number;
  recent_similarity: number;
  collusion_score: number;
}

export type QuestionSource =
  | 'AJRASAKHA'
  | 'AGRI_EXPERT'
  | 'WHATSAPP'
  | 'OUTREACH'
  | 'QUESTION_COLLECTION';

/** Time-bound questions (SLA-driven, handled by the time-bound reallocation cron). */
export const TIME_BOUND_SOURCES: QuestionSource[] = ['AJRASAKHA', 'WHATSAPP'];

/** Manual / non-time-bound questions (added by moderators or via outreach). */
export const MANUAL_SOURCES: QuestionSource[] = ['AGRI_EXPERT', 'OUTREACH', 'QUESTION_COLLECTION'];
export interface IQuestion {
  _id?: string | ObjectId;
  userId?: ObjectId | string;
  question: string;
  contextId?: ObjectId | string | null;
  status: QuestionStatus;
  tag?: Tags;
  totalAnswersCount: number;
  priority: IQuestionPriority;
  details: {
    state: string;
    district: string;
    crop: string | ICropRef;
    season: string;
    domain: string[];
    normalised_crop?: string;
    tools_used?: string[];
  };
  isAutoAllocate: boolean;
  source: QuestionSource;
  embedding: number[];
  aiInitialAnswer?: string;
  aiApprovedSources?: SourceItem[];
  aiApprovedAnswer?: string;
  metrics: IQuestionMetrics | null;
  text?: string;
  closedAt?: Date;
  /** Who closed the question. Set to 'System' when a question is auto-closed because
   *  its reference (parent) question was closed (queue-duplicate propagation). */
  closedBy?: string;
  passedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
  isClosed?: boolean;
  /** When a Gate Keeper pushes a question to the Auditor (status → 'auditor_review'),
   *  this records what it was before — 'dynamic' or 'duplicate' — so the Auditor shows
   *  the right action (Notify User for dynamic, Push to GDB for duplicate). */
  auditorReviewType?: 'dynamic' | 'duplicate';
  isHidden?: false;
  passingRemark?: string;
  isOnHold?: boolean;
  /** Status the question had immediately before being put on hold, used to restore
   *  its original status (e.g. 'dynamic', 'in-review', 'open') when unheld. */
  previousStatus?: QuestionStatus | null;
  isTesting?: boolean;
  messageId?: string;
  threadId?: string;
  /** Wall-clock moment the current hold segment started (SLA timer freezes until unhold). */
  holdAt?: Date | null;
  /** Sum of prior completed hold durations (ms); extended SLA = createdAt + window + this. */
  accumulatedHoldMs?: number;
  originalQuestion?: string;
  authors_history?: IAuthorsHistory[];
  /** for duplicate quesitons */
  similarityScore?: number; // percentage (0–100)
  referenceQuestionId?: ObjectId;
  referenceQuestion?: string;
  referenceSource?: string;
  isExact?: boolean;
  saved_to_draft?: boolean;
  pae_review?: boolean;
  firstAllocationAt?: Date;
  /** Whether this question is eligible to be auto-allocated to a moderator by the
   *  moderator-queue cron. New questions default to true; existing questions were
   *  backfilled to false. When false the question is never assigned to a moderator. */
  autoAllocateModerator?: boolean;
  /** Moderator currently assigned to review this question.
   *  Set by the cron; cleared when the question is closed. */
  moderatorId?: ObjectId | string | null;
  /** Timestamp when a moderator was assigned. Used to calculate moderator handling time (closedAt - moderatorAssignedAt). */
  moderatorAssignedAt?: Date | null;
  /** Whether this question is eligible to be auto-allocated to a gate keeper by the
   *  gate-keeper/auditor queue cron. New questions default to true. Gate keepers
   *  handle dynamic / duplicate / queue_duplicate questions, one at a time. */
  autoAllocateGateKeeper?: boolean;
  /** Gate keeper assigned to this question (set by the cron). Kept for history after
   *  they act (pass / allocate experts / push to auditor) — gateKeeperFinishedAt is
   *  stamped then and the gate keeper is freed via their assignedQuestionIds. */
  gateKeeperId?: ObjectId | string | null;
  /** Timestamp when a gate keeper was assigned. */
  gateKeeperAssignedAt?: Date | null;
  /** Timestamp when the gate keeper finished (acted on) the question. */
  gateKeeperFinishedAt?: Date | null;
  /** Whether this question is eligible to be auto-allocated to an auditor by the
   *  gate-keeper/auditor queue cron. New questions default to true. Auditors handle
   *  auditor_review questions, one at a time. */
  autoAllocateAuditor?: boolean;
  /** Auditor assigned to this question (set by the cron). Kept for history after they
   *  act (push to GDB / notify user) — auditorFinishedAt is stamped then. */
  auditorId?: ObjectId | string | null;
  /** Timestamp when an auditor was assigned. */
  auditorAssignedAt?: Date | null;
  /** Timestamp when the auditor finished (acted on) the question. */
  auditorFinishedAt?: Date | null;
  autoAllocatePaeValidationExpert?: boolean;
  referenceQuestionDetails?: Array<{
    _id: ObjectId | string;
    duplicate: boolean;
  }>;
  popContext?: string;
  isCustomerNotified?: boolean;
  isDuplicateChecked?: boolean;
  toolsUsed?: string[];
  passedBy?: ObjectId | string | null;
  isTrainingQuestion?: boolean;
  feedbacks?: {
    source?: string;
    status?: string;
  }[] | null;
  /** When the most recent feedback was (re)opened on this question. Stamped whenever
   *  a feedback status flips to 'open'. The moderator queue orders feedback questions
   *  by this (rather than the question's original createdAt). */
  recentFeedback?: Date | null;
  /** Set when a moderator cancels a duplicate flag and reopens the question. The
   *  cancel reason and timestamp are recorded in the audit trail, not on the question. */
  isDuplicateCancelled?: boolean;
  isDelayed?: boolean;
  /** Flag to indicate this question is from the user's feedbacksAssigned array (feedback tab) */
  isFeedbackQuestion?: boolean;
  /** PAE validation status for questions ready for final validation.
   *  - 'pending': question is ready for PAE expert validation
   *  - 'in-progress': PAE expert has been assigned and is working on it
   *  - 'completed': PAE expert has completed the validation */
  paeValidation?: 'pending' | 'in-progress' | 'completed';
  autoAllocateFeedback?: boolean;
}

export type SourceType = 'hyper_local' | 'state' | 'central' | 'district' | 'other';

export interface SourceItem {
  sourceType?: SourceType;
  sourceName?: string;
  source: string;
  page?: string | number;
}

/** An entry in the `organization` collection, used to populate the searchable
 *  Organization dropdown on the Edit Source modal (Closed Answers page). */
export interface IOrganization {
  _id?: string | ObjectId;
  org_name: string;
  type: 'central' | 'state' | 'district';
  state: string;
  district?: string;
  address?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

/** A single row of an organization bulk import. `type` is applied to the whole
 *  sheet by the uploader, so it is not part of the row. */
export interface IOrganizationBulkRow {
  org_name: string;
  state: string;
  district?: string;
  address?: string;
}

/** Outcome of one row of an organization bulk import, reported back per row so
 *  the uploader can see exactly what was written and why a row was not. */
export interface IOrganizationBulkResult {
  name: string;
  status: 'created' | 'skipped' | 'failed';
  reason: string;
}

/** A duplicate file recorded against a `pop_unique_documents` document. When a source
 *  matches one of these instead of the document's own `shareable_link`, the ORIGINAL
 *  document's own shareable_link/shareable_name should be surfaced, not this duplicate's. */
export interface IPopDuplicateLink {
  zoho_file_id?: string;
  shareable_link: string;
  shareable_name?: string;
  state?: string;
  crop?: string;
  row_id?: number;
}

/** An entry in the `pop_unique_documents` collection (a separate database, see
 *  POP_DB_URL/POP_DB_NAME), looked up by `shareable_link` to resolve the Source
 *  Reference button on the Edit Source modal (Closed Answers page). */
export interface IPop {
  _id?: string | ObjectId;
  shareable_name: string;
  shareable_link: string;
  year_of_release?: string | number | null;
  live_source_link?: string | null;
  duplicate_links?: IPopDuplicateLink[];
  /** sha256 of this document's own file bytes, plus (merged_sha256s) any documents merged
   *  into it — used for the upload-intake duplicate check. Confirmed with the PoP team:
   *  a match here is NOT a reason to block (it's the normal way to file an existing
   *  document in more places), only to warn the uploader. */
  sha256?: string;
  merged_sha256s?: string[];
}

export type PopRequiredField = 'year_of_release' | 'live_source_link' | 'shareable_name';

/** An entry in PoP's `pop_upload_queue_items` collection (same database as pop_unique_documents) —
 *  read-only, direct Mongo, used only for the upload-intake duplicate pre-check (see
 *  IPopRepository.findQueuedBySha256). Not the full shape PoP's own API returns; just what we need
 *  to tell the uploader "this file is already queued" without round-tripping through their API. */
export interface IPopQueueItemSummary {
  _id?: string | ObjectId;
  sha256: string;
  filename?: string;
  status?: string;
  level?: number;
}

/** A document queued on OUR OWN backend, waiting to be forwarded to PoP's POST
 *  /dashboard/uploads. See backend/src/modules/popUploads — the file's bytes live in GridFS
 *  (bucket `pending_pop_uploads`), referenced by gridfsFileId, not inlined here. */
export interface IPendingPopUpload {
  _id?: string | ObjectId;
  status: 'received' | 'processing' | 'succeeded' | 'failed';
  gridfsFileId: ObjectId;
  filename: string;
  mimetype: string;
  sha256: string;
  fields: Record<string, unknown>;
  placements: Array<{state_id: string; crop_ids?: string[]; organization_ids?: string[]}>;
  language: string;
  uploaderId: string;
  popUserId: string;
  popUserRole: string;
  attempts: number;
  error?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** A source entry as saved on a `updated_sources` record (Closed Answers Edit Source
 *  modal). organization/source are references — the Organization document's and the
 *  matched pop_unique_documents document's own _ids — not copies of their data;
 *  everything else about them is looked up from those documents when a record needs to
 *  be displayed (see NewSourceService.getByAnswerId), never persisted here. page is
 *  entered by the reviewer, since it isn't part of either referenced document.
 *  sourceIndex is that source's position in the *answer's own* `sources` array (in the
 *  `answers` collection), so a reviewer can map this entry back to it - it is not an
 *  index into this document's own `sources` array, which may not be saved in the same
 *  order or with the same length. */
export interface INewSourceItem {
  /** The Organization document's own _id. */
  organization?: string;
  /** The matched pop_unique_documents document's own _id. */
  source?: string;
  page?: number[];
  sourceReferenceStatus: PopMatchStatus | null;
  sourceIndex: number;
  /** Which of year_of_release/live_source_link/shareable_name were identified as
   *  missing on the matched pop_unique_documents document when this source was fetched
   *  (see PopService.lookupBySource/updateMissingFields) - empty when nothing was
   *  missing. Persisted here as a record of what the reviewer had to fill in. */
  missedFields?: PopRequiredField[];
  // The fields below are populated for display only (NewSourceService.getByAnswerId,
  // used by the moderator Before/After view) by looking up `organization`/`source` -
  // they are never persisted and are stripped before a save (see
  // NewSourceService.completeNewSource).
  organizationName?: string;
  organizationType?: SourceType;
  sourceName?: string;
  /** The matched document's live_source_link. */
  originalLink?: string | null;
  /** The matched document's own shareable_link (the Annam.AI archive). */
  archivedLink?: string | null;
  yearOfRelease?: string | number | null;
}


/** Lifecycle of a `updated_sources` record: 'in-progress' from the moment the Edit Source
 *  modal is opened, 'review-completed' once the user saves. 'pending', 'flagged', and 'merged' are not produced by the Edit
 *  Source flow itself — they're reserved for a review workflow. */
export type NewSourceStatus =
  | 'pending'
  | 'review-completed'
  | 'in-progress'
  | 'moderator-in-review'
  | 'flagged'
  | 'merged';

/** Where a saved source's link was found in the `pop_unique_documents` collection,
 *  checked automatically against it when the edit is saved. */
export type PopMatchStatus = 'duplicateMatch' | 'topLevelMatch' | 'notFound';

/** One user opening the Edit Source modal for a `updated_sources` record. Logged the instant
 *  the record is created ('inProgress') — a permanent audit entry, not removed if the
 *  user goes on to complete the edit. Cross-check against the record's own `status` to
 *  see whether this user's edit is still incomplete. closedAt is set separately, whenever
 *  the modal closes (Cancel, Escape, outside click, or after a successful save) — null
 *  means the modal is still open (or was never explicitly closed, e.g. a page refresh).
 *  isActionTaken flips to true once this stint actually changed something - an expert
 *  saving their edit, or a moderator acting on the record - so false plus a set closedAt
 *  means they opened it and left without doing anything. A record can carry more
 *  than one entry when different experts pick it up over time (e.g. after a release back
 *  to 'pending') — how long each reviewer spent is read from that entry's own
 *  startedAt/closedAt rather than being stored. */
export interface INewSourceReviewEntry {
  userId: string;
  name: string;
  /** Which side of the workflow this entry belongs to. Absent on entries written before
   *  moderator review existed, which were all experts. */
  role?: 'expert' | 'moderator';
  startedAt: Date;
  closedAt: Date | null;
  isActionTaken: boolean;
  /** The pop_unique_documents documents this stint found incomplete, each with what was
   *  blank and what the reviewer filled in. Absent when nothing was missing. */
  missingPopDocuments?: IMissingPopDocument[];
}

/** One incomplete pop_unique_documents document a reviewer hit during a stint: which of
 *  the required fields were blank on it (before) and what they saved onto it (after).
 *  updatedFields stays empty when the reviewer closed the modal without filling it in. */
export interface IMissingPopDocument {
  /** The pop_unique_documents document's own _id. */
  popId: string;
  missingFields: PopRequiredField[];
  updatedFields?: Partial<Record<PopRequiredField, string>>;
}

/** What a moderator/admin did to a `updated_sources` record. 'pending' hands it back to
 *  the experts, 'approve' merges the reviewed sources onto the answer, 'flag'/'unflag'
 *  raise and clear a flag, and 'release' gives up a hold so another moderator can pick
 *  the record up. */
export type ModeratorActionType =
  | 'pending'
  | 'approve'
  | 'flag'
  | 'unflag'
  | 'release';

/** One moderator/admin action on a `updated_sources` record - a permanent audit entry,
 *  appended to on every action rather than overwritten. reason is what they typed in the
 *  confirmation modal; it is empty for a release, which asks for none. */
export interface IModeratorAction {
  action: ModeratorActionType;
  /** The status the record was left in by this action. */
  status: NewSourceStatus;
  reason: string;
  changedBy: string;
  changedByName: string;
  changedAt: Date;
}

/** A document written to the `updated_sources` collection whenever a user edits a Closed
 *  Answer's sources via the Edit Source modal. Deliberately does NOT update the
 *  `answers` collection — edits are logged here instead. Created (status:
 *  'inProgress') when the modal opens, then updated (status: 'review-completed')
 *  when the user saves. sourceReferenceStatus lives on each entry in `sources`, not
 *  here, since every source on the answer is saved together and each is checked
 *  against pop_unique_documents independently. */
export interface INewSource {
  _id?: string | ObjectId;
  answerId: string | ObjectId;
  questionId: string | ObjectId;
  sources: INewSourceItem[];
  status: NewSourceStatus;
  reviewArray: INewSourceReviewEntry[];
  /** Every moderator/admin action taken on this record - see IModeratorAction. Absent
   *  until the first one. */
  moderatorActions?: IModeratorAction[];
  createdAt?: Date;
  updatedAt?: Date;
}
export interface PreviousAnswersItem {
  modifiedBy: string | ObjectId;
  oldAnswer: string;
  newAnswer: string;
  modifiedAt?: Date;
}
/** A source entry as written to the answer's own `source_details` (see
 *  NewSourceService.changeStatus) - the same organization/source/page/sourceIndex shape
 *  as a `updated_sources` INewSourceItem, stripped of its sourceReferenceStatus/
 *  missedFields/display-only fields since those don't belong on the answer itself.
 *  organization/source are stored as real ObjectIds here (unlike INewSourceItem, which
 *  keeps them as strings) since this is the shape actually persisted to MongoDB. */
export interface IAnswerSourceDetail {
  organization?: ObjectId;
  source?: ObjectId;
  page?: number[];
  sourceIndex: number;
}

export interface IAnswer {
  _id?: string | ObjectId;
  questionId: string | ObjectId;
  authorId: string | ObjectId;
  answerIteration: number;
  approvalCount: number;
  isFinalAnswer: boolean;
  remarks?: string;
  approvedBy?: string | ObjectId;
  status?: string;
  answer: string;
  reRouted?: boolean;
  modifications?: PreviousAnswersItem[];
  sources: SourceItem[];
  /** Written once the answer's updated_sources review is merged (see
   *  NewSourceService.changeStatus) - the finalized organization/source/page/sourceIndex
   *  for each source, copied from that record's `sources` array. */
  source_details?: IAnswerSourceDetail[];
  embedding: number[];
  createdAt?: Date;
  updatedAt?: Date;
}

export interface IReviewParmeters {
  contextRelevance: boolean;
  technicalAccuracy: boolean;
  practicalUtility: boolean;
  valueInsight: boolean;
  credibilityTrust: boolean;
  readabilityCommunication: boolean;
}

export type ReviewType = 'question' | 'answer';
export type ReviewAction = 'accepted' | 'rejected' | 'modified';

export interface IReview {
  _id?: string | ObjectId;
  reviewType: ReviewType;
  action: ReviewAction;
  questionId: string | ObjectId;
  answerId?: string | ObjectId;
  reviewerId: string | ObjectId;
  reason?: string;
  parameters?: IReviewParmeters;
  createdAt?: Date;
  updatedAt?: Date;
  status?: string;
  reRoutedReview?: boolean;
}

export interface IPreviousAllocations {
  reviewerId: string | ObjectId;
  reasonForChange: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface IAuthorsHistory {
  authorId: string | ObjectId;
  newAuthorId: string | ObjectId;
  reasonForChange: string;
  createdAt: Date;
  updatedAt: Date;
}

// For transcripts
export interface IContext {
  _id?: string | ObjectId;
  text: string;
  createdAt?: Date;
}

export interface ISubmissionHistory {
  updatedBy: string | ObjectId;
  answer?: string | ObjectId;
  reviewId?: string | ObjectId;
  status: 'reviewed' | 'in-review' | 'approved' | 'rejected'; // approved status if  an answer got 3 approvals

  rejectedBy?: string | ObjectId;
  rejectedAnswer?: string | ObjectId;
  reasonForRejection?: string;

  lastModifiedBy?: string | ObjectId;
  modifiedAnswer?: string | ObjectId;
  reasonForLastModification?: string;

  approvedAnswer?: string | ObjectId;

  previousAllocations?: IPreviousAllocations[];

  createdAt: Date;
  updatedAt: Date;
}

/** One feedback-review round on a question — assigned to a reviewer, later finished. */
export interface IFeedbackReview {
  reviewerId: string | ObjectId;
  assignedAt: Date;
  /** Null/absent while the round is still open (in progress). */
  finishedAt?: Date | null;
  closedFeedbacks?: { feedbackId: string; closedAt: Date }[];
}

export enum PAEAction {
  APPROVE = 'approve',
  SUGGESTION = 'suggestion',
}

export interface IQuestionSubmission {
  _id?: string | ObjectId;
  questionId: string | ObjectId;
  lastRespondedBy: string | ObjectId;
  history: ISubmissionHistory[];
  queue: (string | ObjectId)[];
  reviewDelayNotificationSent?: boolean;
  /** Timestamp when the current expert first opened/clicked this time-bound question.
   *  Set via POST /questions/:id/mark-opened. Cleared on each reallocation.
   *  When set → question is "active" → blocked from 45-min auto-reallocation. */
  currentExpertOpenedAt?: Date | null;
  /** Timestamp when the current expert was allocated to this question.
   *  Set on initial allocation and reset on every reallocation.
   *  Used to compute the 45-minute reallocation window for time-bound questions. */
  currentExpertAllocatedAt?: Date | null;
  /**
   * Feedback-review rounds for this question. A question can receive feedback
   * multiple times; each round is one entry with its reviewer and timestamps. A
   * round is "open" while `finishedAt` is null/absent — the allocator assigns a
   * new round only when none is open.
   */
  feedbackReviews?: IFeedbackReview[] | null;
  /** @deprecated superseded by feedbackReviews[]. Kept for legacy documents. */
  // feedbackReviewAssignedAt?: Date | null;
  // /** @deprecated superseded by feedbackReviews[]. Kept for legacy documents. */
  // feedbackReviewFinishedAt?: Date | null;
  // /** @deprecated superseded by feedbackReviews[]. Kept for legacy documents. */
  // feedbackReviewerId?: string | ObjectId | null;
  /** PAE validation records for this question - tracks PAE expert assignment and completion.
   *  Each entry contains the PAE assignment details with timestamps and status. */
  paeValidation?: {
    paeAssignedAt: Date;
    paeId: ObjectId | string;
    paeStatus: 'in-progress' | 'completed';
    paeFinishedAt?: Date | null;
    paeAction?: PAEAction;
  }[];
  createdAt?: Date;
  updatedAt?: Date;
  /** Priority level for assignment engine (low/medium/high). Mirrors the question's priority. */
  priorityLevel?: 'low' | 'medium' | 'high';
  /** Whether this submission is frozen due to a higher-priority assignment on the same expert. */
  isFrozen?: boolean;
  /** Timestamp when the submission was frozen. */
  frozenAt?: Date | null;
  /** Status before the freeze was applied, restored on unfreeze. */
  previousStatus?: string;
}

export interface IComment {
  _id?: string | ObjectId;
  questionId: string | ObjectId;
  answerId: string | ObjectId;
  userId: string | ObjectId;
  userName?: string;
  text: string;
  createdAt: Date;
}

/** Feedback submitted by a PAE expert during validation */
export interface IFeedback {
  _id?: string | ObjectId;
  /** The question this feedback is for */
  questionId: string | ObjectId;
  /** Information about the user who submitted the feedback */
  userId: {
    name: string;
    email: string;
  };
  /** The answer this feedback is associated with (optional) */
  answerId?: string | ObjectId;
  /** Type of feedback (e.g., 'PAE_VALIDATION') */
  type: string;
  /** The feedback comment */
  comment: string;
  /** Optional link with name and source URL */
  link?: {
    name: string;
    source: string;
  };
  /** Status of the feedback: open (pending review), approved, or rejected */
  status: 'open' | 'accept' | 'reject';
  createdAt?: Date;
  /** Timestamp when the feedback was approved (if applicable) */
  approvedAt?: Date | null;
  /** Optional review note from moderator */
  reviewNote?: string | null;
}

export type RequestStatus = 'pending' | 'rejected' | 'approved' | 'in-review';

export interface IRequestResponse {
  reviewedBy: string | ObjectId;
  role: UserRole;
  status: RequestStatus;
  response?: string;
  reviewedAt?: Date;
  reviewerName?: string;
}

export type RequestDetails =
  | { requestType: 'question_flag'; details: IQuestion | null }
  | { requestType: 'others'; details: Record<string, any> | null };

export type IRequest = RequestDetails & {
  _id?: string | ObjectId;
  reason: string;
  requestedBy: string | ObjectId;
  entityId: string | ObjectId;
  responses: IRequestResponse[];
  status: RequestStatus;
  isDeleted?: boolean;
  deletedAt?: Date;
  deletedBy?: string | ObjectId;
  requestedUser?: IUser | null;
  createdAt?: string | Date;
  updatedAt?: string | Date;
  /** Flag indicating if the request is for a training question. 
   * Included in response for admin role to enable UI changes. */
  isTrainingQuestion?: boolean;
};

export type INotificationType =
  | 'flag'
  | 'answer_creation'
  | 'peer_review'
  | 'comment'
  | 'flag_response'
  | 'review_rejected'
  | 'review_modified'
  | 're-routed'
  | 're-routed-rejected-expert'
  | 're-routed-rejected-moderator'
  | 're-routed-answer-created'
  | 'question_from_whatsapp'
  | 'question_from_ajrasakha'
  | 'expert_replacement'
  | 'user_verification'
  | 'delayed_question'
  | 'moderator_approval'
  | 'allocation_removal'
  | 'coordinator_message'
  | 'pop_pending_approval'
  | 'pop_pending_admin_review'
  | 'pop_upload_rejected'
  | 'pop_document_published';
export interface INotification {
  _id?: string | ObjectId;
  userId: string | ObjectId;
  enitity_id?: string | ObjectId;
  title: string;
  type: INotificationType;
  // type: string;
  message: string;
  is_read: boolean;
  createdAt?: string | Date;
  updatedAt?: string | Date;
}

export interface ISubscription {
  _id?: string | ObjectId;
  userId: string | ObjectId;
  expirytime?: Date | null;
  subscription: {
    endpoint: string;
    keys: {
      p256dh: string;
      auth: string;
    };
  };
}
export interface IReviewerHeatmapRow {
  reviewerId: string;
  reviewerName: string;
  counts: Record<string, number>;
}

export interface IReviewerHeatmapResponse {
  data: IReviewerHeatmapRow[];
  total: number;
}

export type RerouteStatus =
  | 'pending'
  | 'expert_rejected'
  | 'expert_completed'
  | 'moderator_rejected'
  | 'moderator_approved'
  | 'approved'
  | 'rejected'
  | 'modified'
  | 'in-review';
export interface IRerouteHistory {
  reroutedBy: ObjectId | string; // Moderator
  reroutedTo: ObjectId | string; // Expert
  reroutedAt: Date | string;
  answerId?: ObjectId | string;
  status: RerouteStatus;
  moderatorRejectionReason?: string;
  rejectionReason?: string; // Only when expert rejects
  comment?: string; // Mandatory when moderator reroutes

  updatedAt: Date | string; // Updated on every status change
}
export interface IReroute {
  _id?: ObjectId | string;

  answerId: ObjectId | string; // Which answer is being rerouted
  questionId: ObjectId | string;

  reroutes: IRerouteHistory[]; // Timeline of reroutes

  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface LevelReportStat {
  month: string;
  data: {
    level: number; // history index (1–10)
    approvedCount: number;
    rejectedCount: number;
    modifiedCount: number;
    totalProcessed: number;
    approvedPercentage: number;
    rejectedPercentage: number;
    modifiedPercentage: number;
    avgTimeTakenMinutes: number; // average time in minutes
  }[];
}
export interface IQuestionEmbedding {
  _id: ObjectId;
  embedding: number[];
}
export interface ISimilarQuestion extends IQuestion {
  similarityScore: number; // percentage (0–100)
  referenceQuestionId: ObjectId;
  referenceQuestion: string;
  referenceSource: string;
  // matched original question
}
export interface AddQuestionResult {
  data: Partial<IQuestion>;
}

// ─── Chatbot Analytics ───────────────────────────────────────────────────────

export type ChatbotChannel = 'voice' | 'text' | 'kcc_agent' | 'ivrs';

export interface IChatbotSession {
  _id?: ObjectId | string;
  userId: ObjectId | string;
  channel: ChatbotChannel;
  language: string; // e.g. 'hindi' | 'telugu' | 'marathi' | 'bhojpuri'
  state: string; // e.g. 'UP' | 'MH'
  crop?: string;
  queryCategory: string; // e.g. 'pest_disease' | 'fertilizer_dosage'
  sessionDurationSec: number;
  csatScore?: number; // 1–5
  voiceAccuracyScore?: number; // 0–100, only for voice channel
  isRepeatQuery: boolean;
  createdAt: Date;
}
export interface ICropRef {
  name: string;
  aliases?: string[];
}

export interface ICropAlias {
  language: string; // BCP-47 code e.g. "te-IN"
  region: string; // e.g. "Andhra and Telangana"
  english_representation: string; // romanised / English representation e.g. "vari"
  native_representation: string; // native script e.g. "వరి"
  source_link?: string; // source URL e.g. "https://agritech.tnau.ac.in/..."
  page_number?: string; // page number reference e.g. "45"
  agri_expert?: string; // expert who verified this term
  remark?: string; // free-text note about this term
  /** Additional sheet columns from an import, keyed by snake_case header (e.g. "Crop Season" -> crop_season). */
  extra_fields?: Record<string, string>;
}

export type CropType = 'crop' | 'chemical' | (string & {});

export const CROP_LIST_SORTS = ['newest', 'oldest', 'name_asc', 'name_desc', 'updated_desc', 'updated_asc'] as const;
export type CropListSort = (typeof CROP_LIST_SORTS)[number];

/** Optional filters for the AgriTech list; an absent field means no filter. */
export interface CropListFilters {
  aliases?: 'with' | 'without';
  image?: 'with' | 'without';
  status?: string;
  /** Matches entries with at least one alias in this language (and region, when both are given). */
  language?: string;
  region?: string;
  /** ISO timestamps bounding updatedAt. */
  updatedFrom?: string;
  updatedTo?: string;
}

/** Crop-side entry types that share the crop structure (title-casing, alias merge,
 *  uniqueness). 'chemical' is handled separately and is intentionally not listed here.
 *
 *  ── To add a new category (e.g. 'insect') just append it here. It automatically
 *     flows to type validation, the /crops/entry-types endpoint, and the whole UI
 *     (add-form category dropdown, the "Other" tab filter, bulk upload). ── */
export const CROP_ENTRY_TYPES = ['crop', 'weed', 'pest', 'disease'] as const;
export type CropEntryType = (typeof CROP_ENTRY_TYPES)[number];

/** The extensible categories shown under the "Other" grouping in the UI — every
 *  crop-side type except the primary 'crop'. Served by /crops/entry-types. */
export const CROP_OTHER_TYPES: string[] = CROP_ENTRY_TYPES.filter(t => t !== 'crop');

/** Every type accepted by the crop create/update endpoints (crop-side + chemical). */
export const ALLOWED_CROP_TYPES = [...CROP_ENTRY_TYPES, 'chemical'] as const;

export interface ICrop {
  _id?: ObjectId | string;
  name: string;
  type?: CropType; // 'crop' (default) | 'weed' | 'pest' | 'disease' | 'chemical'
  /** Optional scientific (binomial) name, e.g. "Oryza sativa". Stored as entered. */
  scientificName?: string | null;
  status?: string; // only relevant when type === 'chemical', any custom string
  /** Public URL of the entry's image (uploaded to GCS / storage emulator). null/absent = none. */
  imageUrl?: string | null;
  aliases: (ICropAlias | string)[]; // string = legacy format; ICropAlias = new format
  crops?: string[]; // associated crops (only for type === 'chemical')
  createdBy?: ObjectId | string;
  updatedBy?: ObjectId | string;
  createdAt?: Date;
  updatedAt?: Date;
  /** Resolved "firstName lastName" for createdBy / updatedBy (populated on read). */
  createdByName?: string;
  updatedByName?: string;
}

export type ChemicalStatus = 'Restricted' | 'Banned';

export interface IChemicalAuditHistory {
  createdBy: ObjectId;
  updatedAt: Date;
  changesMade?: {
    old_name?: string;
    old_status?: string;
  };
}

export interface IChemical {
  _id?: ObjectId | string;
  name: string;
  status: ChemicalStatus;
  aliases?: (ICropAlias | string)[]; // optional structured aliases
  createdBy?: ObjectId | string;
  createdAt?: Date;
  updatedAt?: Date;
  chemical_audit_history?: IChemicalAuditHistory[];
}
export interface ISource {
  source: string; // URL or document reference
  page?: string | number; // optional (some sources may not have page)
  title?: string; // optional (future-proof)
  type?: string; // optional (pdf, link, doc, etc.)
}

export interface IAuthor {
  id: string;
  name: string;
}

export interface ICheckStatusResponse {
  question_id: string;
  status: 'pending' | 'closed' | 'not_found';
  answer: string | null;
  sources: ISource[];
  author: IAuthor | null;
  metadata?: {
    state?: string;
    district?: string;
    crop?: string | ICropRef;
    season?: string;
    domain?: string;
  };
  message?: string | null;
}

export interface IcheckStatusResponseDto {
  success: boolean;
  data: ICheckStatusResponse;
}

export interface WhatsappUser {
  phoneNumber: string;
  messageCount: number;
  firstMessageAt: string;
  lastMessageAt: string;
  lastMessageText: string;
}

export interface WhatsappUsersResponse {
  data: WhatsappUser[];
  total: number;
  skip: number;
  limit: number;
  isPaginated: boolean;
}

export type WaitingQueueStatus = 'waiting' | 'assigned';

export interface IWaitingQueueEntry {
  _id?: string | ObjectId;
  questionId: string | ObjectId;
  priority: 'low' | 'medium' | 'high';
  enqueuedAt: Date;
  status: WaitingQueueStatus;
export type GdbCheckResult = 'PASS' | 'FAIL' | 'NOT_EVALUATED' | 'NOT_APPLICABLE';

export type GdbCleaningStatus =
  | 'pending'
  | 'clean'
  | 'todo'
  | 'fixed'
  | 'dismissed';

/** A reviewer's change to one check: "not a problem" (PASS) or "this is a problem" (FAIL).
 *  The check's own `result` stays as the system found it. */
export interface IGdbCheckOverride {
  result: 'PASS' | 'FAIL';
  comment: string;
  by: string;
  at: Date;
}

export interface IGdbCleaningCheck {
  parameter: string;
  category: string;
  result: GdbCheckResult;
  reason: string;
  /** exact words in the answer to highlight, for a check that found something */
  highlight?: string[];
  override?: IGdbCheckOverride;
}

export interface IGdbCleaningSource {
  sourceName: string;
  source: string;
  page: string;
  /** central, state, district, hyper_local or other: the same types the reviewer app uses */
  sourceType?: 'hyper_local' | 'state' | 'central' | 'district' | 'other';
}

export type GdbCleaningAction =
  | 'accepted'
  | 'dismissed'
  | 'flag_changed'
  | 'sources_edited'
  | 'correction_saved'
  | 'pushed'
  | 'question_edited';

/** One thing a reviewer did on an answer. It is kept on the answer's own row, so the page's
 *  database user needs no other collection. */
export interface IGdbCleaningHistoryEntry {
  userId: ObjectId;
  action: GdbCleaningAction;
  at: Date;
  details?: Record<string, unknown>;
}

/** One answer in the `gdb_cleaning` collection: the answer, the result of each
 *  quality check, and the reviewer's decision. */
export interface IGdbCleaning {
  _id?: ObjectId | string;
  answerId: ObjectId;
  questionId: ObjectId;
  question: string;
  answer: string;
  state: string;
  crop: string;
  domain: string;
  sources: IGdbCleaningSource[];
  /** the sources as the pipeline saved them, kept the first time a reviewer edits them */
  originalSources?: IGdbCleaningSource[];
  sourcesEditedBy?: ObjectId | null;
  sourcesEditedAt?: Date | null;
  /** everything reviewers did on this answer, oldest first */
  history?: IGdbCleaningHistoryEntry[];
  /** set when the accepted correction was pushed to the golden answer */
  pushedAt?: Date | null;
  pushedBy?: ObjectId | null;
  /** the correction text as it was when pushed, so a later edit shows as needing a new push */
  pushedAnswer?: string;
  status: GdbCleaningStatus;
  checks: IGdbCleaningCheck[];
  flags: string[];
  notEvaluated: string[];
  correctedAnswer: string | null;
  comment?: string | null;
  checkedAt: Date | null;
  pipelineVersion: string | null;
  model: string | null;
  reviewedBy: ObjectId | null;
  reviewedAt: Date | null;
}
