
import {IAnswer, PreviousAnswersItem, SourceItem, UserRole} from '#root/shared/interfaces/models.js';
import {
  Analytics,
  AnswerStatusOverview,
  ModeratorApprovalRate,
} from '#root/modules/dashboard/validators/DashboardValidators.js';
import {AggregationCursor, ClientSession, ObjectId} from 'mongodb';
import { SubmissionResponse } from '#root/modules/answer/classes/validators/AnswerValidator.js';

/**
 * Interface representing a repository for answer-related operations.
 */
/** Optional server-side filters for the closed answers list. */
export interface ClosedAnswerFilters {
  /** Inclusive start of the question's closedAt range (ISO date). */
  closedAtStart?: string;
  /** Inclusive end of the question's closedAt range (ISO date). */
  closedAtEnd?: string;
  /** Answer authors to include. */
  authorIds?: string[];
  /** Whether the answer must have sources ('with') or must have none ('without'). */
  sourcePresence?: 'with' | 'without';
  /** Source types the answer must carry at least one of. */
  sourceTypes?: string[];
  /**
   * updated_sources record states to keep ('pending' | 'in-progress' | 'review-completed' |
   * 'merged' | 'flagged'). 'none' (answers nobody has started) is still accepted for
   * completeness but the UI no longer offers it. Flagged records are hidden from the
   * list unless 'flagged' is asked for here.
   */
  newSourceStatuses?: string[];
  /**
   * Pop lookup outcomes ('notFound' | 'topLevelMatch' | 'duplicateMatch') recorded on
   * the answer's reviewed sources. Matches when any one source carries the outcome.
   */
  sourceReferenceStatuses?: string[];
  /**
   * Keeps only answers whose updated_sources record was sent back to 'pending' by a
   * moderator at least once (a moderatorActions entry with action 'pending'), so the
   * answers handed back from moderation can be picked out of the queue.
   */
  sentBackToPending?: boolean;
  /** Inclusive bounds on how many sources the answer carries. */
  minSources?: number;
  maxSources?: number;
  /**
   * Orders the results by a stable pseudo-random key derived from this seed instead
   * of by creation date. The same seed keeps paging consistent; a new one reshuffles.
   */
  shuffleSeed?: number;
  /** Question detail filters. */
  states?: string[];
  crops?: string[];
  domains?: string[];
  priorities?: string[];
  /**
   * The requesting user's role — controls visibility based on the answer's
   * updated_sources review state, not a user-facing query param. Experts don't see
   * answers whose updated_sources record is already 'review-completed'; moderators/admins
   * see only those that are.
   */
  viewerRole?: UserRole;
  /**
   * The requesting user's id — not a user-facing query param. Answers where this user
   * has an 'in-progress' updated_sources record are sorted to the top of their list.
   */
  viewerId?: string;
}

export interface IAnswerRepository {
  /**
   * Adds a new answer for a specific question.
   * @param questionId - The ID of the question to answer.
   * @param authorId - The ID of the author creating the answer.
   * @param answer - The answer content.
   * @param isFinalAnswer - Optional flag indicating if this is the final answer.
   * @param answerIteration - Optional number representing the iteration of this answer.
   * @param session - Optional MongoDB client session for transactions.
   * @returns A promise that resolves to an object containing the inserted answer ID.
   */
  addAnswer(
    questionId: string,
    authorId: string,
    answer: string,
    source: SourceItem[],
    embedding: number[],
    isFinalAnswer?: boolean,
    answerIteration?: number,
    session?: ClientSession,
    status?: string,
    remarks?: string,
    type?:string,
    approvedBy?: string,
  ): Promise<{insertedId: string}>;

  addAjrasakhaAnswer(
    questionId: string,
    userId: string,
    answer: string,
    sources: SourceItem[],
    embedding: number[],
    session?: ClientSession,
  ): Promise<{insertedId: string}>;

  /**
   * Retrieves all questions that have not been answered yet.
   * @param userId- Author id to check submissions
   * @param page - Current page count.
   * @param limit - Total limit count.
   * @param session - Optional MongoDB client session for transactions.
   * @returns A promise that resolves to an array of submissions.
   */
  getAllSubmissions(
    userId: string,
    page: number,
    limit: number,
    session?: ClientSession,
  ): Promise<SubmissionResponse[]>;

  getAllFinalizedAnswers(
    userId: string,
    currentUserId: string,
    date: string,
    status: string,
    session?: ClientSession,
  ): Promise<{
    finalizedSubmissions: any[];
  }>;
  getCurrentUserWorkLoad(
    currentUserId: string,
    session?: ClientSession,
  ): Promise<{
    currentUserAnswersCount: number;
    totalQuestionsCount: number;
    totalInreviewQuestionsCount: number;
  }>;
  /**
   * Adds a new answer for a specific question.
   * @param authorId - The ID of the author creating the answer.
   * @param questionId - The ID of the question to answer.
   * @param session - Optional MongoDB client session for transactions.
   * @returns A promise that resolves to answer or null.
   */
  getByAuthorId(
    authorId: string,
    questionId: string,
    session?: ClientSession,
  ): Promise<IAnswer | null>;

  /**
   * Retrieves all answers for a specific question.
   * @param questionId - The ID of the question.
   * @param session - Optional MongoDB client session for transactions.
   * @returns A promise that resolves to an array of answers.
   */
  getByQuestionId(
    questionId: string,
    session?: ClientSession,
  ): Promise<Partial<IAnswer>[]>;

  /**
   * Retrieves all answers for a specific question.
   * @param questionId - The ID of the answerId.
   * @param session - Optional MongoDB client session for transactions.
   * @returns A promise that resolves to answer.
   */
  getById(answerId: string, session?: ClientSession): Promise<IAnswer>;

  /**
   * Updates an existing answer.
   * @param answerId - The ID of the answer to update.
   * @param updates - Partial object containing the fields to update.
   * @param session - Optional MongoDB client session for transactions.
   * @returns A promise that resolves to an object containing the number of modified documents.
   */
  updateAnswer(
    answerId: string,
    updates: Partial<IAnswer>,
    session?: ClientSession,
  ): Promise<{modifiedCount: number}>;

  /**
   * Updates an existing answer.
   * @param answerId - The ID of the answer to update.
   * @param session - Optional MongoDB client session for transactions.
   * @returns void
   */
  incrementApprovalCount(
    answerId: string,
    session?: ClientSession,
  ): Promise<number>;
  /**
    * Updates an existing answer.
    * @param answerId - The ID of the answer to update.
    * @param session - Optional MongoDB client session for transactions.
    * @returns void
    */
  resetApprovalCount(
    answerId: string,
    session?: ClientSession,
  ): Promise<number>

  /**
   * Deletes an answer by its ID.
   * @param answerId - The ID of the answer to delete.
   * @param session - Optional MongoDB client session for transactions.
   * @returns A promise that resolves to an object containing the number of deleted documents.
   */
  deleteAnswer(
    answerId: string,
    session?: ClientSession,
  ): Promise<{deletedCount: number}>;

  /**
  
     * @param questionId
     * @param session Optional MongoDB session for transaction
     */

  deleteByQuestionId(
    questionId: string,
    session?: ClientSession,
  ): Promise<void>;

  /**
   * Retrieves all goldenFaqs created .
   * @param userId- Moderator Id who created the Golden FAQ
   * @param page - Current page count.
   * @param limit - Total limit count.
   * @param search - Search to find
   * @param session - Optional MongoDB client session for transactions.
   * @returns A promise that resolves to an array of submissions.
   */
  getGoldenFaqs(
    userId: string,
    page: number,
    limit: number,
    search?: string,
    session?: ClientSession,
  ): Promise<{faqs: any[]; totalFaqs: number}>;

  /**
   * Retrieves every answer (including non-final submissions) belonging to
   * a question whose status is 'closed'.
   * @param page - Current page count.
   * @param limit - Total limit count.
   * @param search - Optional search across the answer text and question text.
   * @param session - Optional MongoDB client session for transactions.
   * @returns A promise that resolves to the closed answers and their total count.
   */
  getClosedAnswers(
    page: number,
    limit: number,
    search?: string,
    filters?: ClosedAnswerFilters,
    session?: ClientSession,
  ): Promise<{answers: any[]; totalAnswers: number}>;

  updateAnswerStatus(
    answerId: string,
    updates: Partial<IAnswer>,
    session?: ClientSession,
  ): Promise<{modifiedCount: number}>;

  addAnswerModification(
    answerId: string,
    modification: PreviousAnswersItem,
    session?: ClientSession
  ): Promise<{ modifiedCount: number }>


  /**
   * @param session
   */
  getAnswerOverviewByStatus(
    isTrainingUser?: boolean,
    isAdmin?: boolean,
    session?: ClientSession,
  ): Promise<AnswerStatusOverview[]>;

  /**
   * @param startTime: string,
   * @param endTime - string.
   * @param session - Optional MongoDB client session for transactions.
   */
  getAnswerAnalytics(
    startTime?: string,
    endTime?: string,
    session?: ClientSession,
    state?: string[],
    source?: string[],
    status?: string[],
    isTrainingUser?: boolean,
    isAdmin?: boolean
  ): Promise<{analytics: Analytics}>;


  /**
  * Retrieves historyy of moderator .
  * @param userId- Moderator Id 
  * @param page - Current page count.
  * @param limit - Total limit count.
  * @param session - Optional MongoDB client session for transactions.
  * @returns A promise that resolves to an array of submissions.
  */
  getModeratorActivityHistory(
    moderatorId: string,
    page: number,
    limit: number,
    dateRange?: { from?: string; to?: string },
  selectedHistoryId?:string,
  session?:ClientSession
  )

  /**
   * Groups questions by modification/rejection reasons within a date range
   * @param consecutiveApprovals - Optional filter for approval count
   * @param startDate - Start date for filtering
   * @param endDate - End date for filtering
   * @param session - Optional MongoDB client session for transactions
   * @returns Promise with result, questionsPerMonth, and reasons arrays
   */
  groupbyquestion(
    consecutiveApprovals?: number,
    startDate?: Date,
    endDate?: Date,
    isTrainingUser?: boolean,
    isAdmin?: boolean,
    session?: ClientSession
  ): Promise<{
    result: any[];
    questionsPerMonth: any[];
    reasons: Array<{
      question: string;
      reasonForModification: string[];
      reasonForRejection: string[];
      createdAt: Date;
    }>;
  }>;

  /**
   * Retrieves final answers for a list of question IDs
   * @param questionIds - Array of question IDs to fetch final answers for
   * @param session - Optional MongoDB client session for transactions
   * @returns Promise resolving to array of final answers with isFinalAnswer=true
   */
  getFinalAnswersByQuestionIds(
    questionIds: string[],
    session?: ClientSession,
    projection?: Record<string, 0 | 1>,
  ): Promise<IAnswer[]>;

  /** Streaming cursor over per-question modification/rejection reasons (only rows
   *  that have at least one reason), oldest first. */
  streamQuestionReasons(
    startDate?: Date,
    endDate?: Date,
    isTrainingUser?: boolean,
    isAdmin?: boolean,
  ): Promise<
    AggregationCursor<{
      question: string;
      reasonForModification: string[];
      reasonForRejection: string[];
      createdAt: Date;
    }>
  >;

  /** Answers with a missing/empty `embedding`, for the answer-embedding backfill. Returns
   *  only the fields the backfill needs (id, questionId, answer text, isFinalAnswer). */
  getAnswersMissingEmbedding(
    limit?: number,
  ): Promise<
    {
      _id: ObjectId;
      questionId?: ObjectId;
      answer: string;
      isFinalAnswer: boolean;
    }[]
  >;

  /** Question ids whose final answer was approved by any of the given moderators (approvedBy). */
  getFinalAnswerQuestionIdsByApprover(
    moderatorIds: string[],
    session?: ClientSession,
  ): Promise<string[]>;
}
