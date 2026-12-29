import { IQuestionRepository, IUserActivityMetrics } from '#root/shared/database/interfaces/IQuestionRepository.js';
import {
  IAnswer,
  IContext,
  IQuestion,
  IQuestionSubmission,
  IReview,
  IUser,
  QuestionStatus,
  QuestionSource,
  IReroute,
  ISimilarQuestion,
  ICheckStatusResponse,
} from '#root/shared/interfaces/models.js';
import { GLOBAL_TYPES } from '#root/types.js';
import { inject } from 'inversify';
import { ClientSession, Collection, Document, FindCursor, ObjectId } from 'mongodb';
import { MongoDatabase } from '../MongoDatabase.js';
import { isValidObjectId } from '#root/utils/isValidObjectId.js';
import {
  BadRequestError,
  InternalServerError,
  NotFoundError,
} from 'routing-controllers';
import {
  detailsArray,
  dummyEmbeddings,
  priorities,
  questionStatus,
  sources,
} from '#root/modules/question/utils/questionGen.js';
import {
  Analytics,
  AnalyticsItem,
  AnalyticsTableRow,
  DashboardResponse,
  GoldenDatasetEntry,
  GoldenDataViewType,
  ModeratorApprovalRate,
  QuestionStateBreakdownBySource,
  QuestionStatusOverview,
} from '#root/modules/dashboard/validators/DashboardValidators.js';
import { getReviewerQueuePosition } from '#root/utils/getReviewerQueuePosition.js';
import {
  QuestionLevelResponse,
  ReviewLevelTimeValue,
} from '#root/modules/question/classes/transformers/QuestionLevel.js';
import { buildQuestionFilter } from '#root/utils/buildQuestionFilter.js';
import { delayedStatusClause, displayStatusExpr } from '#root/utils/delayedQuestion.js';
import {
  AllocatedQuestionsBodyDto,
  DetailedQuestionsBodyDto,
  GetDetailedQuestionsQuery,
  QuestionResponse,
} from '#root/modules/question/classes/validators/QuestionVaidators.js';
import { questionListIndexHint } from '#root/utils/questionListIndexHint.js';
import { buildReviewTimeline } from '#root/utils/buildReviewTat.js';
import { getShiftFilter } from '#root/utils/date.utils.js';
import {
  QueueQuestionData,
  RawQueueQuestionRow,
} from '#root/modules/question/interfaces/IQuestionService.js';

const VECTOR_INDEX_NAME = 'questions_vector_index';
const EMBEDDING_FIELD = 'embedding';
const VECTOR_NUM_CANDIDATES = 200;
const VECTOR_COUNT_LIMIT = 20000;

// Only the fields the questions table shows: its columns (question, priority, state,
// crop, domain, status, answers, review level, created/closed), the row badges
// (source, PAE, dynamic, duplicate), the row timer (hold fields) and the tab filters
// (source, status, pae_review, isTrainingQuestion). Everything else is loaded on
// demand through findDetailedQuestions({questionId}).
const QUESTION_LIST_ROW_FIELDS = {
  _id: 1,
  question: 1,
  priority: 1,
  source: 1,
  status: 1,
  tag: 1,
  auditorReviewType: 1,
  'details.state': 1,
  'details.crop': 1,
  'details.normalised_crop': 1,
  'details.domain': 1,
  pae_review: 1,
  similarityScore: 1,
  referenceQuestionId: 1,
  referenceQuestion: 1,
  referenceSource: 1,
  isDuplicateCancelled: 1,
  totalAnswersCount: 1,
  review_level_number: 1,
  createdAt: 1,
  closedAt: 1,
  holdAt: 1,
  accumulatedHoldMs: 1,
  moderatorId: 1,
  isTrainingQuestion: 1,
} as const;

// Answer fields the question details view needs before the submission history is
// opened: enough to tell who answered, approved or rejected what. The answer text,
// sources, remarks and reviews are loaded on demand.
const ANSWER_SUMMARY_FIELDS = {
  _id: 1,
  questionId: 1,
  authorId: 1,
  answerIteration: 1,
  approvalCount: 1,
  isFinalAnswer: 1,
  approvedBy: 1,
  status: 1,
  createdAt: 1,
  updatedAt: 1,
} as const;

// Joins only the submission history length instead of the whole submission document.
function submissionHistoryCountLookupStage(): Document {
  return {
    $lookup: {
      from: 'question_submissions',
      let: { questionId: '$_id' },
      pipeline: [
        { $match: { $expr: { $eq: ['$questionId', '$$questionId'] } } },
        { $limit: 1 },
        {
          $project: {
            _id: 0,
            historyCount: { $size: { $ifNull: ['$history', []] } },
          },
        },
      ],
      as: 'submissionData',
    },
  };
}

// Reads the history length joined by submissionHistoryCountLookupStage (0 when missing).
function submissionHistoryCountExpression(): Document {
  return {
    $ifNull: [{ $arrayElemAt: ['$submissionData.historyCount', 0] }, 0],
  };
}

// Submissions that can be waiting on this user: they hold an in-review history entry,
// or nobody has answered yet and they are in the queue. A superset of the exact rules
// (last entry / first in queue), which an index cannot express.
function submissionsPossiblyWaitingOn(userId: ObjectId): Document {
  return {
    $or: [
      { history: { $elemMatch: { updatedBy: userId, status: 'in-review' } } },
      { queue: userId, 'history.0': { $exists: false } },
    ],
  };
}

// Stages applied after pagination to shape the lean rows of the questions table.
function buildQuestionListRowStages(): Document[] {
  return [
    submissionHistoryCountLookupStage(),
    {
      $addFields: {
        review_level_number: {
          $let: {
            vars: { len: submissionHistoryCountExpression() },
            in: {
              $cond: {
                if: { $lte: ['$$len', 1] }, // length 0 or 1 → Author
                then: 'Author',
                else: { $subtract: ['$$len', 1] }, // length >=2 → length-1
              },
            },
          },
        },
      },
    },
    { $project: QUESTION_LIST_ROW_FIELDS },
  ];
}

// Stages that build the full row (context, submission queue/history, authors history)
// that the list used to return for every question. Now used for a single question only.
function buildFullQuestionRowStages(): Document[] {
  return [
    // JOIN submissions → extract history length
    {
      $lookup: {
        from: 'question_submissions',
        localField: '_id',
        foreignField: 'questionId',
        as: 'submissionData',
      },
    },
    {
      $addFields: {
        review_level_number: {
          $let: {
            vars: {
              len: {
                $cond: {
                  if: { $gt: [{ $size: '$submissionData' }, 0] },
                  then: {
                    $size: { $arrayElemAt: ['$submissionData.history', 0] },
                  },
                  else: 0,
                },
              },
            },
            in: {
              $cond: {
                if: { $lte: ['$$len', 1] }, // length 0 or 1 → return 0
                then: 'Author',
                else: { $subtract: ['$$len', 1] }, // length >=2 → length-1
              },
            },
          },
        },
      },
    },

    {
      $lookup: {
        from: 'contexts',
        localField: 'contextId',
        foreignField: '_id',
        as: 'contextDoc',
      },
    },
    {
      $addFields: {
        context: {
          $ifNull: ['$context', { $arrayElemAt: ['$contextDoc.text', 0] }],
        },
      },
    },

    // JOIN submissions to get queue and history for timer calculation
    {
      $lookup: {
        from: 'question_submissions',
        localField: '_id',
        foreignField: 'questionId',
        as: 'submission',
      },
    },
    {
      $addFields: {
        submission: {
          $cond: {
            if: { $gt: [{ $size: '$submission' }, 0] },
            then: { $arrayElemAt: ['$submission', 0] },
            else: null,
          },
        },
      },
    },
    // Convert ObjectIds to strings for submission data
    {
      $addFields: {
        submission: {
          $cond: {
            if: { $ne: ['$submission', null] },
            then: {
              _id: { $toString: '$submission._id' },
              questionId: { $toString: '$submission.questionId' },
              createdAt: '$submission.createdAt',
              updatedAt: '$submission.updatedAt',
              queue: {
                $map: {
                  input: { $ifNull: ['$submission.queue', []] },
                  as: 'q',
                  in: { $toString: '$$q' },
                },
              },
              history: {
                $map: {
                  input: { $ifNull: ['$submission.history', []] },
                  as: 'h',
                  in: {
                    updatedBy: {
                      _id: {
                        $toString: {
                          $ifNull: ['$$h.updatedBy._id', '$$h.updatedBy'],
                        },
                      },
                      name: '$$h.updatedBy.name',
                    },
                    status: '$$h.status',
                    createdAt: '$$h.createdAt',
                  },
                },
              },
            },
            else: null,
          },
        },
      },
    },
    // JOIN authors_history from question document
    {
      $addFields: {
        authors_history: {
          $map: {
            input: { $ifNull: ['$authors_history', []] },
            as: 'ah',
            in: {
              authorId: {
                $toString: { $ifNull: ['$$ah.authorId', '$$ah.authorId'] },
              },
              newAuthorId: {
                $toString: {
                  $ifNull: ['$$ah.newAuthorId', '$$ah.newAuthorId'],
                },
              },
              createdAt: '$$ah.createdAt',
              reasonForChange: '$$ah.reasonForChange',
            },
          },
        },
      },
    },
    {
      $project: {
        submissionData: 0,
        userId: 0,
        updatedAt: 0,
        contextId: 0,
        metrics: 0,
        embedding: 0,
        contextDoc: 0,
      },
    },
  ];
}

export class QuestionRepository implements IQuestionRepository {
  private QuestionCollection: Collection<IQuestion>;
  private DuplicateQuestionCollection: Collection<ISimilarQuestion>;
  private QuestionSubmissionCollection: Collection<IQuestionSubmission>;
  private AnswersCollection: Collection<IAnswer>;
  private UsersCollection!: Collection<IUser>;
  private ContextCollection: Collection<IContext>;
  private ReviewCollection: Collection<IReview>;
  private ReRouteCollection: Collection<IReroute>;

  /** Queue/moderator-details indexes are built once per process (createIndex is idempotent
   *  but we still avoid the extra round-trips on every init()). */
  private indexesEnsured = false;

  constructor(
    @inject(GLOBAL_TYPES.Database)
    private db: MongoDatabase,
  ) { }

  private async init() {
    this.ContextCollection = await this.db.getCollection<IContext>('contexts');

    this.QuestionCollection =
      await this.db.getCollection<IQuestion>('questions');
    this.DuplicateQuestionCollection =
      await this.db.getCollection<ISimilarQuestion>('duplicate_questions');
    this.QuestionSubmissionCollection =
      await this.db.getCollection<IQuestionSubmission>('question_submissions');
    this.UsersCollection = await this.db.getCollection<IUser>('users');
    this.AnswersCollection = await this.db.getCollection<IAnswer>('answers');
    this.ReviewCollection = await this.db.getCollection<IReview>('reviews');
    this.ReRouteCollection = await this.db.getCollection<IReroute>('reroutes');

    // Build the queue/moderator-details indexes once, in the background, on first use.
    if (!this.indexesEnsured) {
      this.indexesEnsured = true;
      void this.ensureIndexes();
    }
  }

  private async ensureIndexes() {
    try {
      await Promise.all([
        // Existing status/time index (kept).
        this.QuestionCollection.createIndex({ status: 1, createdAt: 1 }),

        // ── All-questions table (findDetailedQuestions / getQuestionStatusSummary) ──
        // Matches the table's default sort so a page is read in index order and the
        // query stops after `limit` rows instead of reading and sorting every question.
        this.QuestionCollection.createIndex(
          { createdAt: -1, _id: -1 },
          { name: 'questions_list_sort' },
        ),
        // Holds every field of the table's default filter (including the answers-count
        // range the UI always sends), so the total count and the status/source summaries
        // are answered from the index alone, without loading each question document
        // (embeddings make those large).
        this.QuestionCollection.createIndex(
          {
            status: 1,
            source: 1,
            isTesting: 1,
            isTrainingQuestion: 1,
            pae_review: 1,
            totalAnswersCount: 1,
          },
          { name: 'questions_list_filter_counts' },
        ),
        // Crop and State column sorts on the questions table (both directions).
        this.QuestionCollection.createIndex(
          { 'details.crop': 1, _id: 1 },
          { name: 'questions_list_sort_crop' },
        ),
        this.QuestionCollection.createIndex(
          { 'details.state': 1, _id: 1 },
          { name: 'questions_list_sort_state' },
        ),
        // Answers column sort (both directions).
        this.QuestionCollection.createIndex(
          { totalAnswersCount: 1, _id: 1 },
          { name: 'questions_list_sort_answers' },
        ),

        // ── Queue-details: expert sections ────────────────────────────────
        // received / allocated / autoAllocateOff / autoAllocateOpen /
        // autoAllocateDelayed + allocated-level-counts all filter
        // source(+isAutoAllocate)+status and sort by createdAt desc.
        this.QuestionCollection.createIndex(
          { source: 1, isAutoAllocate: 1, status: 1, createdAt: -1 },
          { name: 'queue_expert_sections' },
        ),
        // "received" (source only, optional createdAt range) and the
        // getReceivedStatusCounts group-by-status.
        this.QuestionCollection.createIndex(
          { source: 1, status: 1, createdAt: -1 },
          { name: 'queue_received' },
        ),

        // ── Queue-details: moderator sections ─────────────────────────────
        // findUnassignedInReviewQuestions (waiting moderator queue).
        this.QuestionCollection.createIndex(
          {
            status: 1,
            autoAllocateModerator: 1,
            moderatorId: 1,
            createdAt: 1,
          },
          { name: 'queue_moderator_waiting' },
        ),
        // findModeratorAssignedQuestions (allocated moderator queue).
        this.QuestionCollection.createIndex(
          { status: 1, moderatorId: 1, createdAt: 1 },
          { name: 'queue_moderator_allocated' },
        ),
        // findQuestionsWithOpenFeedbacks (waiting-feedback questions merged into the
        // moderator queue): closed questions with an open feedback entry, ordered by
        // recentFeedback. (feedbacks.status is multikey — feedbacks is an array.)
        this.QuestionCollection.createIndex(
          {
            status: 1,
            'feedbacks.status': 1,
            recentFeedback: 1,
            createdAt: 1,
          },
          { name: 'queue_feedback_waiting' },
        ),

        // ── Queue-details: gate keeper / auditor role sections ────────────
        // findUnassignedQuestionsForRole (per assignee field).
        this.QuestionCollection.createIndex(
          { source: 1, status: 1, gateKeeperId: 1, createdAt: 1 },
          { name: 'queue_gatekeeper' },
        ),
        this.QuestionCollection.createIndex(
          { source: 1, status: 1, auditorId: 1, createdAt: 1 },
          { name: 'queue_auditor' },
        ),

        // ── Per-person activity (dashboards, reviewer lifecycle, reports) ──
        // These filter on the assignee alone; the queue indexes above lead with
        // status/source, so without these every request scanned the collection.
        this.QuestionCollection.createIndex(
          { moderatorId: 1, moderatorAssignedAt: 1 },
          { name: 'questions_moderator_activity' },
        ),
        this.QuestionCollection.createIndex(
          { gateKeeperId: 1, gateKeeperFinishedAt: 1 },
          { name: 'questions_gatekeeper_activity' },
        ),
        this.QuestionCollection.createIndex(
          { auditorId: 1, auditorFinishedAt: 1 },
          { name: 'questions_auditor_activity' },
        ),

        // ── Questions table search (findSearchMatchIds) ───────────────────
        this.QuestionCollection.createIndex(
          { threadId: 1 },
          { name: 'questions_thread_id' },
        ),
        // Holds every field the text search reads, so matching never loads the
        // question documents (embeddings make those large).
        this.QuestionCollection.createIndex(
          { createdAt: -1, _id: -1, isTesting: 1, question: 1, threadId: 1 },
          { name: 'questions_search_covered' },
        ),

        // "Stuck" section: submissions allocated >45min ago and never opened.
        this.QuestionSubmissionCollection.createIndex(
          { currentExpertAllocatedAt: 1 },
          { name: 'submission_stuck' },
        ),
        // "Opened but idle" section: submissions opened >45min ago.
        this.QuestionSubmissionCollection.createIndex(
          { currentExpertOpenedAt: 1 },
          { name: 'submission_opened_idle' },
        ),
      ]);
    } catch (error) {
      console.error('Failed to create queue-details indexes:', error);
    }
  }

  private async getEmbeddingForText(text: string): Promise<number[]> {
    throw new Error(
      'getEmbeddingForText not implemented. Replace with your embedding call.',
    );
  }

  async addQuestions(
    userId: string,
    contextId: string,
    questions: string[],
    session?: ClientSession,
  ): Promise<{ insertedCount: number }> {
    try {
      await this.init();

      if (!userId || !isValidObjectId(userId)) {
        throw new BadRequestError('Invalid or missing userId');
      }
      if (!contextId || !isValidObjectId(contextId)) {
        throw new BadRequestError('Invalid or missing contextId');
      }
      if (!Array.isArray(questions) || questions.length === 0) {
        throw new BadRequestError('Questions must be a non-empty array');
      }

      const uploadData: IQuestion[] = questions.map((question: string) => {
        const randomDetails =
          detailsArray[Math.floor(Math.random() * detailsArray.length)];
        const randomSource =
          sources[Math.floor(Math.random() * sources.length)];
        const randomPrioriy =
          priorities[Math.floor(Math.random() * priorities.length)];

        return {
          question,
          userId: new ObjectId(userId),
          context: new ObjectId(contextId),
          status: 'open',
          details: randomDetails,
          source: randomSource,
          embedding: dummyEmbeddings,
          metrics: null,
          text: `Question: ${question}`,
          totalAnswersCount: 0,
          isAutoAllocate: true,
          priority: randomPrioriy,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
      });

      const result = await this.QuestionCollection.insertMany(uploadData, {
        session,
      });

      return { insertedCount: result.insertedCount };
    } catch (error) {
      throw new InternalServerError(
        `Error while adding questions, More/ ${error}`,
      );
    }
  }
  async addDummyQuestion(
    userId: string,
    contextId: string,
    question: string,
    session?: ClientSession,
  ): Promise<IQuestion> {
    try {
      await this.init();

      if (!userId || !isValidObjectId(userId)) {
        throw new BadRequestError('Invalid or missing userId');
      }
      if (!contextId || !isValidObjectId(contextId)) {
        throw new BadRequestError('Invalid or missing contextId');
      }
      if (!question || typeof question !== 'string') {
        throw new BadRequestError('Question must be a non-empty string');
      }

      const randomDetails =
        detailsArray[Math.floor(Math.random() * detailsArray.length)];
      const randomSource = sources[Math.floor(Math.random() * sources.length)];
      const randomPrioriy =
        priorities[Math.floor(Math.random() * priorities.length)];
      const randomStatus =
        questionStatus[Math.floor(Math.random() * questionStatus.length)];

      const newQuestion: IQuestion = {
        question,
        userId: new ObjectId(userId),
        contextId: new ObjectId(contextId),
        status: randomStatus,
        details: randomDetails,
        source: randomSource,
        embedding: dummyEmbeddings,
        metrics: null,
        text: `Question: ${question}`,
        totalAnswersCount: 0,
        isAutoAllocate: true,
        priority: randomPrioriy,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const result = await this.QuestionCollection.insertOne(newQuestion, {
        session,
      });

      return { ...newQuestion, _id: result.insertedId };
    } catch (error) {
      throw new InternalServerError(`Error while adding question: ${error}`);
    }
  }

  async addQuestion(
    question: IQuestion,
    session?: ClientSession,
  ): Promise<IQuestion> {
    try {
      await this.init();
      if (!question._id) question._id = new ObjectId();
      // New questions are eligible for moderator auto-allocation by default.
      if (question.autoAllocateModerator === undefined) {
        question.autoAllocateModerator = true;
      }

      await this.QuestionCollection.insertOne(question, { session });

      return { ...question, _id: question._id.toString() };
    } catch (error) {
      throw new InternalServerError(`Failed to add question ${error}`);
    }
  }

  async getByContextId(
    contextId: string,
    session?: ClientSession,
  ): Promise<IQuestion[]> {
    try {
      await this.init();

      if (!contextId || !isValidObjectId(contextId)) {
        throw new BadRequestError('Invalid or missing contextId');
      }

      const questions = await this.QuestionCollection.find(
        {
          context: new ObjectId(contextId),
        },
        { session },
      ).toArray();

      const formattedQuestions: IQuestion[] = questions.map(q => ({
        ...q,
        _id: q._id?.toString(),
        userId: q.userId?.toString(),
        contextId: q.contextId?.toString(),
      }));
      return formattedQuestions;
    } catch (error) {
      throw new InternalServerError(`Failed to get Question:, More/ ${error}`);
    }
  }

  /** Data fix: standardise a state name. Sets details.state = standardizedTo for every
   *  question whose details.state currently matches one of currentValues (exact match). */
  async normalizeQuestionState(
    currentValues: string[],
    standardizedTo: string,
    session?: ClientSession,
  ): Promise<{ matched: number; modified: number }> {
    try {
      await this.init();
      const result = await this.QuestionCollection.updateMany(
        { 'details.state': { $in: currentValues } },
        { $set: { 'details.state': standardizedTo, updatedAt: new Date() } },
        { session },
      );
      return { matched: result.matchedCount, modified: result.modifiedCount };
    } catch (error) {
      throw new InternalServerError(
        `Failed to normalize question state: ${error}`,
      );
    }
  }

  /** Data fix: standardise question district names, validated against the `districts`
   *  collection. For each { existingName, standardiseTo }: only when `standardiseTo` exists
   *  as a districtNameEnglish do we set details.district = standardiseTo for questions whose
   *  details.district === existingName. Names whose `standardiseTo` isn't a known district
   *  are returned in `notMatching` and left untouched. */
  async normalizeQuestionDistricts(
    mappings: { existingName: string; standardiseTo: string }[],
  ): Promise<{
    results: {
      existingName: string;
      standardiseTo: string;
      matchedInDistricts: boolean;
      matched: number;
      modified: number;
    }[];
    notMatching: { existingName: string; standardiseTo: string }[];
  }> {
    try {
      await this.init();
      const districtsCollection =
        await this.db.getCollection<{ districtNameEnglish?: string }>('districts');

      // Which of the target names actually exist in the districts collection?
      const targets = Array.from(new Set(mappings.map(m => m.standardiseTo)));
      const existingDocs = await districtsCollection
        .find(
          { districtNameEnglish: { $in: targets } },
          { projection: { districtNameEnglish: 1, _id: 0 } },
        )
        .toArray();
      const validSet = new Set(
        existingDocs.map(d => d.districtNameEnglish).filter(Boolean),
      );

      const results: {
        existingName: string;
        standardiseTo: string;
        matchedInDistricts: boolean;
        matched: number;
        modified: number;
      }[] = [];
      const notMatching: { existingName: string; standardiseTo: string }[] = [];

      for (const m of mappings) {
        if (!validSet.has(m.standardiseTo)) {
          notMatching.push({
            existingName: m.existingName,
            standardiseTo: m.standardiseTo,
          });
          results.push({ ...m, matchedInDistricts: false, matched: 0, modified: 0 });
          continue;
        }
        const res = await this.QuestionCollection.updateMany(
          { 'details.district': m.existingName },
          { $set: { 'details.district': m.standardiseTo, updatedAt: new Date() } },
        );
        results.push({
          existingName: m.existingName,
          standardiseTo: m.standardiseTo,
          matchedInDistricts: true,
          matched: res.matchedCount,
          modified: res.modifiedCount,
        });
      }

      return { results, notMatching };
    } catch (error) {
      throw new InternalServerError(
        `Failed to normalize question districts: ${error}`,
      );
    }
  }

  /** Audit: scan every question's details.state / details.district and return the distinct
   *  values that don't exist in the `states` (stateNameEnglish) / `districts`
   *  (districtNameEnglish) collections. Each unknown district is additionally looked up in the
   *  `blocks` (blockNameEnglish) and `villages` (villageNameEnglish) collections — if it turns
   *  out to be a block/village name, its districtCode + stateCode are attached so it can be
   *  mapped back. Empty/null values are ignored. */
  async findUnknownQuestionGeo(): Promise<{
    unknownStates: string[];
    /** Unknown districts that WERE resolvable via a block/village → their real district. */
    matchedDistricts: {
      name: string;
      foundIn: 'block' | 'village';
      districtCode: number | null;
      stateCode: number | null;
      districtNameEnglish: string | null;
    }[];
    /** Unknown districts not found in districts, blocks or villages. */
    notMatchingDistricts: string[];
  }> {
    try {
      await this.init();
      const statesCollection =
        await this.db.getCollection<{ stateNameEnglish?: string }>('states');
      const districtsCollection =
        await this.db.getCollection<{
          districtNameEnglish?: string;
          districtCode?: number;
        }>('districts');
      const blocksCollection = await this.db.getCollection<{
        blockNameEnglish?: string;
        districtCode?: number;
        stateCode?: number;
      }>('blocks');
      const villagesCollection = await this.db.getCollection<{
        villageNameEnglish?: string;
        districtCode?: number;
        stateCode?: number;
      }>('villages');

      const [qStates, qDistricts, stateNames, districtNames] = await Promise.all([
        this.QuestionCollection.distinct('details.state'),
        this.QuestionCollection.distinct('details.district'),
        statesCollection.distinct('stateNameEnglish'),
        districtsCollection.distinct('districtNameEnglish'),
      ]);

      const stateSet = new Set(
        (stateNames as unknown[]).filter(
          (s): s is string => typeof s === 'string' && s.length > 0,
        ),
      );
      const districtSet = new Set(
        (districtNames as unknown[]).filter(
          (d): d is string => typeof d === 'string' && d.length > 0,
        ),
      );

      const unknownStates = (qStates as unknown[]).filter(
        (s): s is string =>
          typeof s === 'string' && s.trim().length > 0 && !stateSet.has(s),
      );
      const unknownDistrictNames = (qDistricts as unknown[]).filter(
        (d): d is string =>
          typeof d === 'string' && d.trim().length > 0 && !districtSet.has(d),
      );

      // Resolve each unknown district against blocks/villages to recover its codes, matching
      // by case-insensitive regex (so "chittoor" matches "Chittoor" etc.).
      const escapeRegex = (s: string) =>
        s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const nameRegexes = unknownDistrictNames.map(
        n => new RegExp(`^${escapeRegex(n.trim())}$`, 'i'),
      );
      const [blockMatches, villageMatches] =
        nameRegexes.length === 0
          ? [[], []]
          : await Promise.all([
            blocksCollection
              .find(
                { blockNameEnglish: { $in: nameRegexes } },
                { projection: { blockNameEnglish: 1, districtCode: 1, stateCode: 1, _id: 0 } },
              )
              .toArray(),
            villagesCollection
              .find(
                { villageNameEnglish: { $in: nameRegexes } },
                { projection: { villageNameEnglish: 1, districtCode: 1, stateCode: 1, _id: 0 } },
              )
              .toArray(),
          ]);
      // Key maps by lowercased name so the case-insensitive match lines back up.
      const blockMap = new Map(
        blockMatches.map(b => [(b.blockNameEnglish ?? '').toLowerCase(), b]),
      );
      const villageMap = new Map(
        villageMatches.map(v => [(v.villageNameEnglish ?? '').toLowerCase(), v]),
      );

      // First pass: figure out where (if anywhere) each unknown district resolves.
      const resolved = unknownDistrictNames.sort().map(name => {
        const key = name.trim().toLowerCase();
        const b = blockMap.get(key);
        if (b) {
          return {
            name,
            foundIn: 'block' as const,
            districtCode: b.districtCode ?? null,
            stateCode: b.stateCode ?? null,
          };
        }
        const v = villageMap.get(key);
        if (v) {
          return {
            name,
            foundIn: 'village' as const,
            districtCode: v.districtCode ?? null,
            stateCode: v.stateCode ?? null,
          };
        }
        return { name, foundIn: null as null, districtCode: null, stateCode: null };
      });

      // Resolve the real districtNameEnglish for the district codes we recovered.
      const codes = Array.from(
        new Set(
          resolved
            .map(r => r.districtCode)
            .filter((c): c is number => typeof c === 'number'),
        ),
      );
      const districtDocs = codes.length
        ? await districtsCollection
          .find(
            { districtCode: { $in: codes } },
            { projection: { districtCode: 1, districtNameEnglish: 1, _id: 0 } },
          )
          .toArray()
        : [];
      const codeToName = new Map(
        districtDocs.map(d => [d.districtCode, d.districtNameEnglish ?? null]),
      );

      const matchedDistricts: {
        name: string;
        foundIn: 'block' | 'village';
        districtCode: number | null;
        stateCode: number | null;
        districtNameEnglish: string | null;
      }[] = [];
      const notMatchingDistricts: string[] = [];

      for (const r of resolved) {
        if (r.foundIn) {
          matchedDistricts.push({
            name: r.name,
            foundIn: r.foundIn,
            districtCode: r.districtCode,
            stateCode: r.stateCode,
            districtNameEnglish:
              r.districtCode != null ? codeToName.get(r.districtCode) ?? null : null,
          });
        } else {
          notMatchingDistricts.push(r.name);
        }
      }

      return {
        unknownStates: unknownStates.sort(),
        matchedDistricts,
        notMatchingDistricts,
      };
    } catch (error) {
      throw new InternalServerError(
        `Failed to audit question geo values: ${error}`,
      );
    }
  }

  async getById(
    questionId: string,
    session?: ClientSession,
  ): Promise<IQuestion> {
    try {
      await this.init();

      if (!questionId || !isValidObjectId(questionId)) {
        throw new BadRequestError('Invalid or missing questionId');
      }

      const question = await this.QuestionCollection.findOne(
        {
          _id: new ObjectId(questionId),
        },
        { session },
      );

      if (!question)
        throw new NotFoundError(`Failed to find question ${questionId}`);

      const formattedQuestion: IQuestion = {
        ...question,
        _id: question._id?.toString(),
        userId: question.userId?.toString(),
        contextId: question.contextId?.toString(),
      };

      return formattedQuestion;
    } catch (error) {
      throw new InternalServerError(`Failed to get Question:, More/ ${error}`);
    }
  }

  async getByMessageId(
    messageId: string,
    session?: ClientSession,
  ): Promise<IQuestion | null> {
    try {
      await this.init();
      if (!messageId) {
        throw new BadRequestError('Invalid or missing messageId');
      }
      const question = await this.QuestionCollection.findOne(
        { messageId },
        { session },
      );
      if (!question) return null;
      return {
        ...question,
        _id: question._id?.toString(),
        userId: question.userId?.toString(),
        contextId: question.contextId?.toString(),
      };
    } catch (error) {
      throw new InternalServerError(`Failed to get Question by messageId: ${error}`);
    }
  }

  async getByThreadId(
    threadId: string,
    session?: ClientSession,
  ): Promise<IQuestion | null> {
    try {
      await this.init();
      if (!threadId) {
        throw new BadRequestError('Invalid or missing threadId');
      }
      const question = await this.QuestionCollection.findOne(
        { threadId },
        { session },
      );
      if (!question) return null;
      return {
        ...question,
        _id: question._id?.toString(),
        userId: question.userId?.toString(),
        contextId: question.contextId?.toString(),
      };
    } catch (error) {
      throw new InternalServerError(`Failed to get Question by threadId: ${error}`);
    }
  }

  async findByIds(ids: ObjectId[]): Promise<IQuestion[]> {
    try {
      await this.init();

      if (!ids || ids.length === 0) {
        return [];
      }

      const questions = await this.QuestionCollection.find({
        _id: { $in: ids },
      }).toArray();

      return questions.map(q => ({
        ...q,
        _id: q._id?.toString(),
        userId: q.userId?.toString(),
        contextId: q.contextId?.toString(),
      }));
    } catch (error) {
      throw new InternalServerError(`Failed to find questions by IDs: ${error}`);
    }
  }

  // Loads questions by id with only the fields the questions table renders.
  async findQuestionListRowsByIds(ids: ObjectId[]): Promise<IQuestion[]> {
    try {
      await this.init();

      if (!ids || ids.length === 0) {
        return [];
      }

      const questions = await this.QuestionCollection.find(
        { _id: { $in: ids } },
        { projection: QUESTION_LIST_ROW_FIELDS },
      ).toArray();

      return questions.map(q => ({ ...q, _id: q._id?.toString() }));
    } catch (error) {
      throw new InternalServerError(
        `Failed to find question rows by IDs: ${error}`,
      );
    }
  }

  /** Find questions that reference the given question (referenceQuestionId), optionally
   *  filtered by status. Used to propagate a close to queue-duplicate children. */
  async findByReferenceQuestionId(
    referenceQuestionId: string,
    status?: QuestionStatus,
    session?: ClientSession,
  ): Promise<IQuestion[]> {
    await this.init();
    if (!isValidObjectId(referenceQuestionId)) return [];
    const filter: Record<string, unknown> = {
      referenceQuestionId: new ObjectId(referenceQuestionId),
    };
    if (status) filter.status = status;
    return this.QuestionCollection.find(filter, { session }).toArray();
  }

  async findDetailedQuestions(
    query: GetDetailedQuestionsQuery & { searchEmbedding: number[] | null },
    body?: DetailedQuestionsBodyDto,
  ): Promise<{ questions: IQuestion[]; totalPages: number; totalCount: number }> {
    try {
      await this.init();

      // On-demand fetch of one question's full row (e.g. the edit dialog). The
      // paginated list below only returns the fields the table renders.
      if (query.questionId) {
        return this.findDetailedQuestionById(query.questionId);
      }

      const escapeRegex = (str: string) =>
        str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // Matches the value as sent, lowercase, uppercase and capitalised. Exact values
      // let MongoDB seek straight to them in the index; a case-insensitive regex
      // (/^value$/i) cannot narrow the index range and scans the whole field.
      const caseInsensitiveStringFilter = (field: string, value?: string) => {
        if (value && value !== 'all') {
          const lower = value.toLowerCase();
          const variants = new Set([
            value,
            lower,
            value.toUpperCase(),
            lower.charAt(0).toUpperCase() + lower.slice(1),
          ]);
          filter[field] = { $in: Array.from(variants) };
        }
      };

      let {
        search,
        searchEmbedding,
        status,
        source,
        state,
        crop,
        normalised_crop,
        priority,
        answersCountMin,
        answersCountMax,
        dateRange,
        startTime,
        endTime,
        domain,
        user,
        assignedUser,
        page = 1,
        limit = 10,
        review_level,
        closedAtStart,
        closedAtEnd,
        consecutiveApprovals,
        autoAllocateFilter,
        autoAllocateModeratorFilter,
        feedbackFilter,
        sort,
        closedInTwoHrs,
        hiddenQuestions,
        duplicateQuestions,
        isOnHold,
        unallocatedQuestions,
        pae_review,
        is_non_agri,
        is_dynamic,
        is_testing,
        isTrainingQuestion,
        moderatorId,
        gateKeeperId,
        auditorId,
      } = query;
      //  const filter: any = {};
      const filter: any = {
        // isHidden: { $ne: true }, // default to exclude hidden questions
        // isOnHold: { $ne: true }, // default to exclude on hold questions
        isTesting: { $ne: true },
        isTrainingQuestion: { $ne: true },
      };
      if (pae_review) {
        filter.pae_review = { $eq: true };
      }
      if (!pae_review) {
        // Same result as "false or missing" (pae_review is only ever set to true), but
        // unlike $exists:false it can be answered from the questions_list_filter_counts index.
        filter.pae_review = { $ne: true };
      }

      // --- Hidden question filter ---
      if (hiddenQuestions === 'true' || status === 'pass') {
        filter.isHidden = { $eq: true }; // filter by hidden questions
      }

      // --- on Hold question filter ---
      if (isOnHold === 'true') filter.isOnHold = { $eq: true }; // filter by on hold questions

      // --- Unallocated questions filter ---
      // Single aggregation: join questions (open/delayed) with question_submissions,
      // then match: no submission, OR empty queue, OR last history status != 'in-review' with non-empty queue
      if (unallocatedQuestions === 'true') {
        const unallocatedDocs = await this.QuestionCollection.aggregate([
          { $match: { status: { $in: ['open', 'delayed'] } } },
          {
            $lookup: {
              from: 'question_submissions',
              let: { qId: '$_id' },
              pipeline: [
                { $match: { $expr: { $eq: ['$questionId', '$$qId'] } } },
                { $project: { queue: 1, history: 1 } },
              ],
              as: 'sub',
            },
          },
          { $addFields: { sub: { $arrayElemAt: ['$sub', 0] } } },
          {
            $match: {
              $or: [
                // No submission OR empty queue
                { $expr: { $eq: [{ $size: { $ifNull: ['$sub.queue', []] } }, 0] } },
                // Queue not empty + history not empty + last history status != 'in-review'
                {
                  $and: [
                    { $expr: { $gt: [{ $size: { $ifNull: ['$sub.queue', []] } }, 0] } },
                    {
                      $expr: {
                        $gt: [{ $size: { $ifNull: ['$sub.history', []] } }, 0],
                      },
                    },
                    {
                      $expr: {
                        $ne: [
                          {
                            $arrayElemAt: [
                              {
                                $map: {
                                  input: { $ifNull: ['$sub.history', []] },
                                  as: 'h',
                                  in: '$$h.status',
                                },
                              },
                              -1,
                            ],
                          },
                          'in-review',
                        ],
                      },
                    },
                  ],
                },
              ],
            },
          },
          { $project: { _id: 1 } },
        ]).toArray();

        filter._id = { $in: unallocatedDocs.map(d => d._id) };
      }

      //for duplicate questions.
      // duplicateQuestions === 'true'
      //       ? this.DuplicateQuestionCollection
      //       :

      // --- setting the collection with respect to the duplicate questions filter ---
      const questionsCollection = this
        .QuestionCollection as Collection<IQuestion>;

      // --- Auto Allocate Filter ---
      if (autoAllocateFilter && autoAllocateFilter !== 'all') {
        if (autoAllocateFilter === 'on') {
          filter.isAutoAllocate = true;
        } else if (autoAllocateFilter === 'off') {
          filter.isAutoAllocate = false;
        }
      }

      // --- Auto Allocate Moderator Filter ---
      if (autoAllocateModeratorFilter && autoAllocateModeratorFilter !== 'all') {
        if (autoAllocateModeratorFilter === 'on') {
          filter.autoAllocateModerator = true;
        } else if (autoAllocateModeratorFilter === 'off') {
          filter.autoAllocateModerator = false;
        }
      }

      // --- Feedback Status Filter ---
      if (feedbackFilter && feedbackFilter !== 'all') {
        const normFeedback = feedbackFilter.toLowerCase();
        if (!filter.$and) filter.$and = [];

        if (normFeedback === 'open') {
          filter.$and.push({
            $or: [
              { feedbacks: { $elemMatch: { status: { $regex: '^open$', $options: 'i' } } } },
              { feedback: { $elemMatch: { status: { $regex: '^open$', $options: 'i' } } } },
            ],
          });
        } else if (normFeedback === 'closed') {
          filter.$and.push({
            $or: [
              {
                feedbacks: {
                  $elemMatch: { status: { $regex: '^closed$', $options: 'i' } },
                  $not: { $elemMatch: { status: { $regex: '^open$', $options: 'i' } } },
                },
              },
              {
                feedback: {
                  $elemMatch: { status: { $regex: '^closed$', $options: 'i' } },
                  $not: { $elemMatch: { status: { $regex: '^open$', $options: 'i' } } },
                },
              },
            ],
          });
        }
      }

      // --- Filters ---

      const isDynamicTab =
        is_dynamic === 'true' ||
        is_dynamic === true ||
        (status && status.toLowerCase() === 'dynamic');

      if (isDynamicTab) {
        const isHoldFilter =
          isOnHold === 'true' ||
          (isOnHold as any) === true ||
          (status && status.toLowerCase() === 'hold');
        const isPassFilter =
          hiddenQuestions === 'true' ||
          (hiddenQuestions as any) === true ||
          (status && status.toLowerCase() === 'pass');

        if (isHoldFilter) {
          filter.isOnHold = { $eq: true };
          delete filter.status;
          if (!filter.$and) filter.$and = [];
          filter.$and.push({
            $or: [
              { tag: { $in: ['dynamic', 'static_dynamic'] } },
              { previousStatus: 'dynamic' },
            ],
          });
        } else if (isPassFilter) {
          filter.isHidden = { $eq: true };
          filter.status = 'pass';
          if (!filter.$and) filter.$and = [];
          filter.$and.push({
            tag: { $in: ['dynamic', 'static_dynamic'] },
          });
        } else if (status && status.toLowerCase() !== 'all' && status.toLowerCase() !== 'dynamic') {
          caseInsensitiveStringFilter('status', status);
          if (!filter.$and) filter.$and = [];
          filter.$and.push({
            tag: { $in: ['dynamic', 'static_dynamic'] },
          });
        } else {
          filter.status = 'dynamic';
        }
      } else {
        // --- Status filter with special handling for static_dynamic ---
        // When status is 'static_dynamic', filter by tag field instead of status field
        if (status && status.toLowerCase() === 'static_dynamic') {
          filter.tag = { $regex: '^static_dynamic$', $options: 'i' };
        } else if (status && status.toLowerCase() === 'delayed') {
          // Same rule as the list marker and the status summary (see utils/delayedQuestion.ts).
          if (!filter.$and) filter.$and = [];
          filter.$and.push(delayedStatusClause());
        } else {
          caseInsensitiveStringFilter('status', status);
        }
      }
      caseInsensitiveStringFilter('source', source);
      caseInsensitiveStringFilter('priority', priority);

      // --- Non-Agri / Dynamic tab filter ---
      // When on Non-Agri tab → only show non_agri questions.
      // On any OTHER tab (and no explicit status filter) → exclude non_agri and dynamic.
      // Dynamic tab sends status=dynamic via caseInsensitiveStringFilter above.
      if (is_non_agri === 'true' || is_non_agri === true) {
        filter.status = 'non_agri';
      } else if (!isDynamicTab && filter.status === undefined) {
        filter.status = { $nin: ['non_agri'] };
      }

      // --- Testing tab filter ---
      // Test questions are excluded from every tab by the base `isTesting: {$ne:true}`
      // filter. The Testing tab opts back IN: override it to show ONLY test questions.
      if (is_testing === 'true' || is_testing === true) {
        filter.isTesting = true;
      }

      // --- Training tab filter ---
      // Training questions are excluded from every tab by the base `isTrainingQuestion: {$ne:true}`
      // filter. The Training tab opts back IN: override it to show ONLY training questions.
      if (isTrainingQuestion === 'true' || isTrainingQuestion === true) {
        filter.isTrainingQuestion = true;
      }

      // --- Dedicated (moderator-assigned) tab filter ---
      // When filtering by moderatorId, always restrict to active statuses only
      // (in-review, re-routed, duplicate or pae_submitted), overriding any status filter
      // the frontend sent. 'duplicate' and 'pae_submitted' are included because the
      // moderator-queue cron assigns those to moderators alongside in-review ones.
      if (moderatorId) {
        const modOid = new ObjectId(moderatorId as string);
        // Match both a correct ObjectId AND any legacy doc where moderatorId was
        // persisted as a serialized Buffer ({ buffer: { data: [...12 bytes...] } }),
        // so those still surface in the moderator's assignments until migrated.
        if (!filter.$and) filter.$and = [];
        filter.$and.push({
          $or: [
            { moderatorId: modOid },
            { 'moderatorId.buffer.data': Array.from(modOid.id) },
          ],
        });
        filter.status = { $in: ['in-review', 're-routed', 'duplicate', 'pae_submitted'] };
        // A moderator's assignments span all question types (including PAE questions),
        // so drop the pae_review restriction applied above for the normal tabs —
        // otherwise pae_review:true assignments would be hidden from "My Assignments".
        delete filter.$or;
        delete filter.pae_review;
      }

      // --- Gate keeper "My Assignments" tab: questions assigned to this gate keeper,
      // restricted to the gate-keeper handling statuses. ---
      if (gateKeeperId) {
        if (!filter.$and) filter.$and = [];
        filter.$and.push({ gateKeeperId: new ObjectId(gateKeeperId as string) });
        filter.status = { $in: ['dynamic', 'duplicate', 'queue_duplicate'] };
        delete filter.$or;
        delete filter.pae_review;
      }

      // --- Auditor "My Assignments" tab: questions assigned to this auditor,
      // restricted to the auditor_review status. ---
      if (auditorId) {
        if (!filter.$and) filter.$and = [];
        filter.$and.push({ auditorId: new ObjectId(auditorId as string) });
        filter.status = { $in: ['auditor_review'] };
        delete filter.$or;
        delete filter.pae_review;
      }

      // --- State filter (from body array) ---
      if (body?.states && body.states.length > 0) {
        filter['details.state'] = { $in: body.states };
      }
      if (crop && crop.length > 0) {
        const validCrops = crop.filter(c => c && c !== 'all');
        if (validCrops.length === 1) {
          filter['details.crop'] = {
            $regex: `^${escapeRegex(validCrops[0])}$`,
            $options: 'i',
          };
        } else if (validCrops.length > 1) {
          filter['details.crop'] = {
            $in: validCrops.map(c => new RegExp(`^${escapeRegex(c)}$`, 'i')),
          };
        }
      }
      // --- Domain filter: multi-select — `domain` is a comma-joined list of selected
      // domains ("all"/empty = no filter). details.domain is stored as an array, so $in
      // on case-insensitive regexes matches a question when ANY of its domains is selected.
      const selectedDomains = (domain ?? '')
        .split(',')
        .map(d => d.trim())
        .filter(d => d && d !== 'all');
      if (selectedDomains.length > 0) {
        filter['details.domain'] = {
          $in: selectedDomains.map(d => new RegExp(`^${escapeRegex(d)}$`, 'i')),
        };
      }

      // --- Normalized Crop Filter (from body array) ---
      if (body?.normalisedCrops && body.normalisedCrops.length > 0) {
        const hasNotSet = body.normalisedCrops.includes('__NOT_SET__');
        const realCrops = body.normalisedCrops.filter(c => c !== '__NOT_SET__');
        if (!hasNotSet) {
          filter['details.normalised_crop'] = { $in: realCrops };
        } else {
          const orConditions: any[] = [
            { 'details.normalised_crop': { $exists: false } },
            { 'details.normalised_crop': null },
            { 'details.normalised_crop': '' },
          ];
          if (realCrops.length > 0) {
            orConditions.push({ 'details.normalised_crop': { $in: realCrops } });
          }
          if (!filter.$and) filter.$and = [];
          filter.$and.push({ $or: orConditions });
        }
      }
      const approvalCount =
        consecutiveApprovals && consecutiveApprovals !== 'all'
          ? parseInt(consecutiveApprovals, 10)
          : null;
      // --- Consecutive Approvals Filter ---
      if (approvalCount !== null && !isNaN(approvalCount)) {
        // Only exclude closed questions for consecutive approvals
        filter.status = { $not: { $regex: '^closed$', $options: 'i' } };

        const answers = await this.AnswersCollection.aggregate(
          [
            {
              $group: {
                _id: '$questionId',
                latestCreatedAt: { $max: '$createdAt' },
              },
            },
            {
              $lookup: {
                from: 'answers',
                let: { qId: '$_id', created: '$latestCreatedAt' },
                pipeline: [
                  {
                    $match: {
                      $expr: {
                        $and: [
                          { $eq: ['$questionId', '$$qId'] },
                          { $eq: ['$createdAt', '$$created'] },
                        ],
                      },
                    },
                  },
                  {
                    $project: {
                      _id: 1,
                      questionId: 1,
                      approvalCount: 1,
                      createdAt: 1,
                    },
                  },
                ],
                as: 'latestAnswer',
              },
            },
            { $unwind: '$latestAnswer' },

            {
              $match: {
                'latestAnswer.approvalCount': approvalCount,
              },
            },

            {
              $project: {
                questionId: '$_id',
              },
            },
          ],
          { allowDiskUse: true },
        ).toArray();

        const approvalFilteredIds = answers.map(a => a.questionId.toString());

        if (approvalFilteredIds.length === 0) {
          return { questions: [], totalPages: 0, totalCount: 0 };
        }

        // Intersect with existing _id filter if present
        if (filter._id) {
          filter._id = {
            $in: approvalFilteredIds
              .map(id => new ObjectId(id))
              .filter(id =>
                filter._id.$in.some((existing: any) => existing.equals(id)),
              ),
          };
        } else {
          filter._id = {
            $in: approvalFilteredIds.map(id => new ObjectId(id)),
          };
        }
      }

      if (answersCountMin !== undefined || answersCountMax !== undefined) {
        filter.totalAnswersCount = {};
        if (answersCountMin !== undefined)
          filter.totalAnswersCount.$gte = answersCountMin;
        if (answersCountMax !== undefined)
          filter.totalAnswersCount.$lte = answersCountMax;
      }

      // --- Date Range Filter ---
      //  Priority: Custom date > Predefined dateRange
      if (startTime || endTime) {
        const filterDate: any = {};

        if (startTime) {
          filterDate.$gte = new Date(`${startTime}T00:00:00.000+05:30`);
        }

        if (endTime) {
          filterDate.$lte = new Date(`${endTime}T23:59:59.999+05:30`);
        }

        filter.createdAt = filterDate;
      } else if (dateRange && dateRange !== 'all') {
        const now = new Date();
        let startDate: Date | undefined;

        switch (dateRange) {
          case 'today':
            startDate = new Date(now.setHours(0, 0, 0, 0));
            break;
          case 'week':
            startDate = new Date(now.setDate(now.getDate() - 7));
            break;
          case 'month':
            startDate = new Date(now.setMonth(now.getMonth() - 1));
            break;
          case 'quarter':
            startDate = new Date(now.setMonth(now.getMonth() - 3));
            break;
          case 'year':
            startDate = new Date(now.setFullYear(now.getFullYear() - 1));
            break;
        }

        if (startDate) filter.createdAt = { $gte: startDate };
      } else if (closedAtEnd || closedAtStart) {
        const filterDate: any = {};

        if (closedAtStart) {
          filterDate.$gte = new Date(`${closedAtStart}T00:00:00.000+05:30`);
        }

        if (closedAtEnd) {
          filterDate.$lte = new Date(`${closedAtEnd}T23:59:59.999+05:30`);
        }

        filter.closedAt = filterDate;
      }

      if (closedInTwoHrs) {
        // Filter for questions closed within 2 hours of creation
        filter.status = 'closed';
        filter.$expr = {
          $lte: [
            { $subtract: ['$closedAt', '$createdAt'] },
            2 * 60 * 60 * 1000, // 2 hours in milliseconds
          ],
        };
      }

      let questionIdsByUser: string[] | null = null;
      if (user && user !== 'all') {
        const submissions = await this.QuestionSubmissionCollection.find({
          'history.updatedBy': new ObjectId(user),
        })
          .project({ questionId: 1 })
          .toArray();

        questionIdsByUser = submissions.map(s => s.questionId.toString());

        if (questionIdsByUser.length === 0) {
          return { questions: [], totalPages: 0, totalCount: 0 };
        }

        filter._id = { $in: questionIdsByUser.map(id => new ObjectId(id)) };
      }

      if (assignedUser && assignedUser !== 'all') {
        const userObjId = new ObjectId(assignedUser);
        const userStr = assignedUser.toString();

        const submissions = await this.QuestionSubmissionCollection.find({
          $or: [
            {
              $and: [
                { history: { $size: 0 } },
                { queue: { $size: 1 } },
                { $or: [{ 'queue.0': userObjId }, { 'queue.0': userStr }] },
              ],
            },
            {
              $and: [
                { history: { $not: { $size: 0 } } },
                {
                  $expr: {
                    $and: [
                      { $eq: [{ $arrayElemAt: ['$history.status', -1] }, 'in-review'] },
                      {
                        $in: [
                          { $arrayElemAt: ['$history.updatedBy', -1] },
                          [userObjId, userStr],
                        ],
                      },
                    ],
                  },
                },
              ],
            },
          ],
        })
          .project({ questionId: 1 })
          .toArray();

        const assignedQuestionIds = submissions.map(s => s.questionId.toString());

        if (assignedQuestionIds.length === 0) {
          return { questions: [], totalPages: 0, totalCount: 0 };
        }

        if (filter._id) {
          filter._id = {
            $in: assignedQuestionIds
              .map(id => new ObjectId(id))
              .filter(id => filter._id.$in.some((existing: any) => existing.equals(id))),
          };
        } else {
          filter._id = { $in: assignedQuestionIds.map(id => new ObjectId(id)) };
        }
      }
      // --- review_level filter (Level 1–9) ---
      // --- review_level filter ---
      if (review_level && review_level !== 'all') {
        const numericLevel = parseInt(
          review_level.replace('Level ', '').trim(),
        );

        if (!isNaN(numericLevel)) {
          let requiredSize = numericLevel + 1;

          // Special rule: Level 0 (Author) → history.length = 0
          if (numericLevel === 0) {
            requiredSize = 0;
          }

          const submissionQuery: any = { history: { $size: requiredSize } };
          // For levels > 0, only include submissions where the current level is still in-review
          if (numericLevel > 0) {
            submissionQuery[`history.${numericLevel}.status`] = 'in-review';
          }

          const submissions = await this.QuestionSubmissionCollection.find(
            submissionQuery,
          )
            .project({ questionId: 1 })
            .toArray();

          const levelFilteredIds = submissions.map(s =>
            s.questionId.toString(),
          );

          if (levelFilteredIds.length === 0) {
            return { questions: [], totalPages: 0, totalCount: 0 };
          }

          if (filter._id) {
            filter._id = {
              $in: levelFilteredIds
                .map(id => new ObjectId(id))
                .filter(id => filter._id.$in.some((u: any) => u.equals(id))),
            };
          } else {
            filter._id = { $in: levelFilteredIds.map(id => new ObjectId(id)) };
          }
        }
      }

      let totalCount = 0;
      let result = [];

      const isSearchTermObjectId = isValidObjectId(search);
      // Vector search is disabled for the keyword search path — users expect
      // exact/regex keyword matching, not semantic similarity results.
      // The semantic path is kept but will never trigger when search is set.
      const isSemanticQuery = false;
      if (
        !isSearchTermObjectId &&
        isSemanticQuery &&
        searchEmbedding &&
        searchEmbedding.length > 0
      ) {
        const countPipeline = [
          {
            $vectorSearch: {
              index: 'review_questions_vector_index',
              path: 'embedding',
              queryVector: searchEmbedding,
              numCandidates: 500,
              limit,
            },
          },
          { $match: filter },
          { $count: 'count' },
        ];

        const countResult = await questionsCollection
          .aggregate(countPipeline)
          .toArray();
        totalCount = countResult[0]?.count ?? 0;

        const totalPages = Math.ceil(totalCount / limit);

        if (totalCount === 0) {
          return { questions: [], totalPages, totalCount };
        }

        // --- DATA FETCH with vector search ---
        const pipeline = [
          {
            $vectorSearch: {
              index: 'review_questions_vector_index',
              path: 'embedding',
              queryVector: searchEmbedding,
              numCandidates: 500,
              limit,
            },
          },
          { $match: filter },
          {
            $lookup: {
              from: 'question_submissions',
              localField: '_id',
              foreignField: 'questionId',
              as: 'submissionData',
            },
          },

          // ---- APPLY REVIEW LEVEL LOGIC ----
          {
            $addFields: {
              review_level_number: {
                $let: {
                  vars: {
                    len: {
                      $cond: {
                        if: { $gt: [{ $size: '$submissionData' }, 0] },
                        then: {
                          $size: { $arrayElemAt: ['$submissionData.history', 0] },
                        },
                        else: 0,
                      },
                    },
                  },
                  in: {
                    $cond: {
                      if: { $lte: ['$$len', 1] }, // 0 or 1 → return 0
                      then: 'Author',
                      else: { $subtract: ['$$len', 1] }, // >=2 → len-1
                    },
                  },
                },
              },
            },
          },
          {
            $lookup: {
              from: 'contexts',
              localField: 'contextId',
              foreignField: '_id',
              as: 'contextDoc',
            },
          },
          {
            $addFields: {
              context: {
                $ifNull: ['$context', { $arrayElemAt: ['$contextDoc.text', 0] }],
              },
            },
          },
          // JOIN submissions to get queue and history for timer calculation
          {
            $lookup: {
              from: 'question_submissions',
              localField: '_id',
              foreignField: 'questionId',
              as: 'submission',
            },
          },
          {
            $addFields: {
              submission: {
                $cond: {
                  if: { $gt: [{ $size: '$submission' }, 0] },
                  then: { $arrayElemAt: ['$submission', 0] },
                  else: null,
                },
              },
            },
          },
          // Convert ObjectIds to strings for submission data
          {
            $addFields: {
              submission: {
                $cond: {
                  if: { $ne: ['$submission', null] },
                  then: {
                    _id: { $toString: '$submission._id' },
                    questionId: { $toString: '$submission.questionId' },
                    createdAt: '$submission.createdAt',
                    updatedAt: '$submission.updatedAt',
                    queue: {
                      $map: {
                        input: { $ifNull: ['$submission.queue', []] },
                        as: 'q',
                        in: { $toString: '$$q' },
                      },
                    },
                    history: {
                      $map: {
                        input: { $ifNull: ['$submission.history', []] },
                        as: 'h',
                        in: {
                          updatedBy: {
                            _id: {
                              $toString: {
                                $ifNull: ['$$h.updatedBy._id', '$$h.updatedBy'],
                              },
                            },
                            name: '$$h.updatedBy.name',
                          },
                          status: '$$h.status',
                          createdAt: '$$h.createdAt',
                        },
                      },
                    },
                  },
                  else: null,
                },
              },
            },
          },
          // JOIN authors_history from question document
          {
            $addFields: {
              authors_history: {
                $map: {
                  input: { $ifNull: ['$authors_history', []] },
                  as: 'ah',
                  in: {
                    authorId: {
                      $toString: { $ifNull: ['$$ah.authorId', '$$ah.authorId'] },
                    },
                    newAuthorId: {
                      $toString: {
                        $ifNull: ['$$ah.newAuthorId', '$$ah.newAuthorId'],
                      },
                    },
                    createdAt: '$$ah.createdAt',
                    reasonForChange: '$$ah.reasonForChange',
                  },
                },
              },
            },
          },
          {
            $project: {
              submissionData: 0,
              userId: 0,
              updatedAt: 0,
              contextId: 0,
              metrics: 0,
              embedding: 0,
              contextDoc: 0,
              score: { $meta: 'vectorSearchScore' },
            },
          },
          {
            $addFields: {
              statusOrder: {
                $cond: {
                  if: { $eq: [{ $toLower: '$status' }, 'closed'] },
                  then: 1,
                  else: 0,
                },
              },
            },
          },
          { $sort: { statusOrder: 1, score: -1 } },
          { $skip: (page - 1) * limit },
          { $limit: limit },
        ];

        result = await questionsCollection.aggregate(pipeline).toArray();

        const formattedQuestions: IQuestion[] = result.map((q: any) => ({
          ...q,
          _id: q._id.toString(),
          details: { ...q.details },
        }));

        return { questions: formattedQuestions, totalPages, totalCount };
      }

      let isTextSearch = false;
      if (search && search.trim() !== '') {
        // A search must surface ANY matching question that exists in the DB,
        // independent of every tab / scope / filter (status, source, PAE-review,
        // moderator assignment, crop, date range, etc.). So discard the entire
        // accumulated filter and match on the search term alone — only the
        // isTesting exclusion is kept so seeded test data never leaks in.
        for (const key of Object.keys(filter)) delete filter[key];
        isTextSearch = true;
      }

      // Determine sort order
      // let sortStage: any = { statusOrder: 1, createdAt: -1, _id: -1 };
      let sortStage: any = { createdAt: -1, _id: -1 };
      let needsPriorityMapping = false;
      let needsReviewLevelSort = false;

      if (sort) {
        const lastUnderscore = sort.lastIndexOf('_');
        const field =
          lastUnderscore === -1 ? sort : sort.slice(0, lastUnderscore);
        const order =
          lastUnderscore === -1 ? 'desc' : sort.slice(lastUnderscore + 1);
        const sortOrder = order === 'asc' ? 1 : -1;

        // Column sorts no longer put closed questions last: that needed a computed
        // statusOrder on every question, which forced a full read and sort of the
        // collection. The _id tie-breaker follows the column's direction so a single
        // { field: 1, _id: 1 } index serves both ascending and descending sorts.
        if (field === 'question') {
          sortStage = { question: sortOrder, _id: sortOrder };
        } else if (field === 'state') {
          sortStage = { 'details.state': sortOrder, _id: sortOrder };
        } else if (field === 'crop') {
          sortStage = { 'details.crop': sortOrder, _id: sortOrder };
        } else if (field === 'domain') {
          sortStage = { 'details.domain': sortOrder, _id: sortOrder };
        } else if (field === 'priority') {
          needsPriorityMapping = true;
          sortStage = { priorityOrder: sortOrder, _id: sortOrder };
        } else if (field === 'status') {
          sortStage = { statusOrder: sortOrder, _id: sortOrder };
        } else if (field === 'answers') {
          sortStage = { totalAnswersCount: sortOrder, _id: sortOrder };
        } else if (field === 'created') {
          sortStage = { createdAt: sortOrder, _id: sortOrder };
        } else if (field === 'review_level') {
          needsReviewLevelSort = true;
          sortStage = { review_level_sort_value: sortOrder, _id: sortOrder };
        }
      }

      /*  result = await this.QuestionCollection.find(filter)
        .sort({createdAt: -1})
        .skip((page - 1) * limit)
        .limit(limit)
        .project({
          userId: 0,
          updatedAt: 0,
          contextId: 0,
          metrics: 0,
          embedding: 0,
        })
        .toArray();*/

      // Find the matching ids first, from an index alone, then load only the rows of
      // the requested page. The createdAt sorts (default) get their ids already in
      // order, so they stop at SEARCH_COUNT_CAP matches and slice the page here; other
      // column sorts need every match and are paged by the pipeline.
      const SEARCH_COUNT_CAP = 1000;
      let searchMatchCount = 0;
      let rowsToSkip = (page - 1) * limit;
      if (isTextSearch) {
        const sortsByCreatedAt = 'createdAt' in sortStage;
        const matchIds = await this.findSearchMatchIds(
          search!.trim(),
          sortsByCreatedAt ? sortStage.createdAt : -1,
          sortsByCreatedAt
            ? Math.max(SEARCH_COUNT_CAP, rowsToSkip + limit)
            : undefined,
        );
        searchMatchCount = Math.min(matchIds.length, SEARCH_COUNT_CAP);
        if (sortsByCreatedAt) {
          filter._id = { $in: matchIds.slice(rowsToSkip, rowsToSkip + limit) };
          rowsToSkip = 0;
        } else {
          filter._id = { $in: matchIds };
        }
      }

      const aggregationPipeline: any[] = [{ $match: filter }];

      // Only compute statusOrder when the chosen sort uses it. A computed field before
      // $sort forces MongoDB to scan and sort every matching document, which is what
      // made the default (createdAt) listing slow on large collections.
      if ('statusOrder' in sortStage) {
        aggregationPipeline.push({
          $addFields: {
            statusOrder: {
              $switch: {
                branches: [
                  { case: { $eq: [{ $toLower: '$status' }, 'open'] }, then: 1 },
                  { case: { $eq: [{ $toLower: '$status' }, 'delayed'] }, then: 2 },
                  { case: { $eq: [{ $toLower: '$status' }, 're-routed'] }, then: 3 },
                  { case: { $eq: [{ $toLower: '$status' }, 'in-review'] }, then: 4 },
                  { case: { $eq: [{ $toLower: '$status' }, 'closed'] }, then: 5 },
                  { case: { $eq: [{ $toLower: "$status" }, "hold"] }, then: 6 },
                ],
                default: 7,
              },
            },
          },
        });
      }

      // Add priority mapping if needed
      if (needsPriorityMapping) {
        aggregationPipeline.push({
          $addFields: {
            priorityOrder: {
              $switch: {
                branches: [
                  { case: { $eq: ['$priority', 'critical'] }, then: 1 },
                  { case: { $eq: ['$priority', 'high'] }, then: 2 },
                  { case: { $eq: ['$priority', 'medium'] }, then: 3 },
                  { case: { $eq: ['$priority', 'low'] }, then: 4 },
                ],
                default: 5,
              },
            },
          },
        });
      }

      if (needsReviewLevelSort) {
        aggregationPipeline.push(
          submissionHistoryCountLookupStage(),
          {
            $addFields: {
              review_level_sort_value: {
                $let: {
                  vars: { len: submissionHistoryCountExpression() },
                  in: {
                    $cond: {
                      if: { $lte: ['$$len', 1] },
                      then: 0,
                      else: { $subtract: ['$$len', 1] },
                    },
                  },
                },
              },
            },
          },
        );
      }

      aggregationPipeline.push(
        { $sort: sortStage },
        { $skip: rowsToSkip },
        { $limit: limit },
      );

      // The total count and the page are independent, so run them together.
      // Lean rows: only what the questions table renders. The rest is fetched on
      // demand with ?questionId=<id> (see findDetailedQuestionById).
      const [matchingCount, pageRows] = await Promise.all([
        isTextSearch
          ? searchMatchCount
          : questionsCollection.countDocuments(filter),
        questionsCollection
          .aggregate(
            [...aggregationPipeline, ...buildQuestionListRowStages()],
            questionListIndexHint(filter, sortStage),
          )
          .toArray(),
      ]);
      totalCount = matchingCount;
      result = pageRows;
      const totalPages = Math.ceil(totalCount / limit);

      // // --- Total count for pagination ---
      // const totalCount = await this.QuestionCollection.countDocuments(filter);
      // const totalPages = Math.ceil(totalCount / limit);

      // // --- Paginated data ---
      // const result = await this.QuestionCollection.find(filter)
      //   .sort({createdAt: -1})
      //   .skip((page - 1) * limit)
      //   .limit(limit)
      //   .project({
      //     userId: 0,
      //     updatedAt: 0,
      //     contextId: 0,
      //     metrics: 0,
      //     embedding: 0,
      //   })
      //   .toArray();

      // --- Convert ObjectIds to string ---
      const formattedQuestions: IQuestion[] = result.map((q: any) => ({
        ...q,
        _id: q._id.toString(),
        details: { ...q.details },
      }));

      return { questions: formattedQuestions, totalPages, totalCount };
    } catch (error) {
      throw new InternalServerError(`Failed to get Questions: ${error}`);
    }
  }

  // Ids of the non-test questions matching a search term, ordered by createdAt.
  // Case-insensitive substring match on question text and threadId.
  private async findSearchMatchIds(
    term: string,
    createdAtOrder: 1 | -1,
    limit?: number,
  ): Promise<ObjectId[]> {
    const toIds = (rows: { _id?: any }[]) => rows.map(r => r._id as ObjectId);

    // Pasted ids: plain index lookups, no text matching needed.
    if (!/\s/.test(term)) {
      const exact: any[] = [{ threadId: term }];
      if (/^[0-9a-fA-F]{24}$/.test(term)) exact.push({ _id: new ObjectId(term) });
      const exactRows = await this.QuestionCollection.find(
        { $or: exact, isTesting: { $ne: true } } as any,
        { projection: { _id: 1 } },
      )
        .sort({ createdAt: createdAtOrder, _id: createdAtOrder })
        .toArray();
      if (exactRows.length > 0) return toIds(exactRows);
    }

    const regex = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const contains = (field: string) => ({
      $cond: [
        { $eq: [{ $type: field }, 'string'] },
        { $regexMatch: { input: field, regex, options: 'i' } },
        false,
      ],
    });

    // The match is computed in $project, not written as a $regex filter: MongoDB
    // would otherwise load each full document to evaluate the filter. This way the
    // whole search is answered from questions_search_covered.
    const rows = await this.QuestionCollection.aggregate([
      { $sort: { createdAt: createdAtOrder, _id: createdAtOrder } },
      {
        $project: {
          isMatch: {
            $and: [
              { $ne: ['$isTesting', true] },
              { $or: [contains('$question'), contains('$threadId')] },
            ],
          },
        },
      },
      { $match: { isMatch: true } },
      ...(limit ? [{ $limit: limit }] : []),
      { $project: { _id: 1 } },
    ], {
      // Same keys as questions_search_covered; the default list index also satisfies
      // the sort but would load every document.
      hint: { createdAt: -1, _id: -1, isTesting: 1, question: 1, threadId: 1 },
    }).toArray();
    return toIds(rows);
  }

  // Returns one question with the full row data (context, submission, authors history)
  // in the same response shape as the paginated list.
  private async findDetailedQuestionById(
    questionId: string,
  ): Promise<{ questions: IQuestion[]; totalPages: number; totalCount: number }> {
    const rows = await this.QuestionCollection.aggregate([
      { $match: { _id: new ObjectId(questionId) } },
      ...buildFullQuestionRowStages(),
    ]).toArray();

    const questions: IQuestion[] = rows.map((q: any) => ({
      ...q,
      _id: q._id.toString(),
      details: { ...q.details },
    }));

    return {
      questions,
      totalPages: questions.length,
      totalCount: questions.length,
    };
  }

  async getAllocatedQuestions(
    userId: string,
    query: GetDetailedQuestionsQuery,
    session?: ClientSession,
    body?: AllocatedQuestionsBodyDto,
  ): Promise<QuestionResponse[]> {
    try {
      await this.init();

      const { filter: sortFilter, page = 1, limit = 10 } = query;

      const skip = (page - 1) * limit;

      const userObjectId = new ObjectId(userId);

      /* const submissions = await this.QuestionSubmissionCollection.aggregate([
        {
          $addFields: {
            lastHistory: {$arrayElemAt: ['$history', -1]},
            historyCount: {$size: {$ifNull: ['$history', []]}},
            firstInQueue: {$arrayElemAt: ['$queue', 0]},
          },
        },
        {
          $match: {
            $or: [
              {
                'lastHistory.updatedBy': userObjectId,
                'lastHistory.status': 'in-review',
                $or: [
                  {'lastHistory.answer': {$exists: false}},
                  {'lastHistory.answer': null},
                  {'lastHistory.answer': ''},
                ],
              },
              {
                historyCount: 0, // if there is no history means , there is no submision yet so this is the first expert who is submitting
                firstInQueue: userObjectId,
              },
            ],
          },
        },
      ]).toArray();*/
      const submissions = await this.QuestionSubmissionCollection.aggregate([
        // Narrow to this user's submissions through the queue / history.updatedBy
        // indexes; the exact visibility rules are applied below.
        { $match: submissionsPossiblyWaitingOn(userObjectId) },
        // --------------------------------------------------
        // 1. Minimal helper fields
        // --------------------------------------------------
        {
          $addFields: {
            historyCount: { $size: { $ifNull: ['$history', []] } },
            lastHistory: { $arrayElemAt: ['$history', -1] },
            firstInQueue: { $arrayElemAt: ['$queue', 0] },
          },
        },

        // --------------------------------------------------
        // 2. Main match logic (INLINE review_level handling)
        // --------------------------------------------------
        {
          $match: {
            $expr: {
              $and: [
                // ===============================
                // Review level vs history length
                // ===============================
                {
                  $or: [
                    // all → no filtering
                    { $eq: [query.review_level, 'all'] },

                    // Author → historyCount = 0
                    {
                      $and: [
                        { $eq: [query.review_level, 'Author'] },
                        { $eq: ['$historyCount', 0] },
                      ],
                    },

                    // Level X → historyCount = X + 1
                    {
                      $and: [
                        {
                          $regexMatch: {
                            input: query.review_level,
                            regex: /^Level\s\d+$/,
                          },
                        },
                        {
                          $eq: [
                            '$historyCount',
                            {
                              $add: [
                                {
                                  $toInt: {
                                    $arrayElemAt: [
                                      { $split: [query.review_level, ' '] },
                                      1,
                                    ],
                                  },
                                },
                                1,
                              ],
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },

                // ===============================
                // Submission visibility logic
                // ===============================
                {
                  $or: [
                    // Case 1: User is current reviewer
                    {
                      $and: [
                        { $eq: ['$lastHistory.updatedBy', userObjectId] },
                        { $eq: ['$lastHistory.status', 'in-review'] },
                        {
                          $or: [
                            { $not: ['$lastHistory.answer'] },
                            { $eq: ['$lastHistory.answer', null] },
                            { $eq: ['$lastHistory.answer', ''] },
                          ],
                        },
                      ],
                    },

                    // Case 2: First reviewer
                    {
                      $and: [
                        { $eq: ['$historyCount', 0] },
                        { $eq: ['$firstInQueue', userObjectId] },
                      ],
                    },
                  ],
                },
              ],
            },
          },
        },
      ]).toArray();
      const reviewLevelByQuestionId = new Map(
        submissions.map((sub: any) => {
          const historyCount = sub?.historyCount ?? 0;
          const reviewLevelNumber = historyCount <= 1 ? 'Author' : historyCount - 1;
          return [sub?.questionId?.toString(), reviewLevelNumber];
        }),
      );

      const assignedAtByQuestionId = new Map(
        submissions.map((sub: any) => {
          const historyCount = sub?.historyCount ?? 0;
          const assignedAt = historyCount === 0
            ? sub?.currentExpertAllocatedAt
            : (sub?.lastHistory?.assignedAt ?? sub?.lastHistory?.createdAt);
          return [sub?.questionId?.toString(), assignedAt];
        }),
      );

      // Rerouted questions live in the `reroutes` collection, not in the
      // submission history/queue, so the allocation logic above never surfaces
      // them. Pull the ones still pending action for this expert and merge them
      // in — but ONLY when the caller explicitly opts in via includeRerouted
      // (the Expert Management dashboard). The normal answering queue
      // (QA interface) must stay reroute-free since reroutes have their own
      // dedicated flow. Also limit to the unfiltered ('all') or dedicated
      // 'rerouted' level views.
      const includeRerouted =
        query.includeRerouted === 'true' &&
        (query.review_level === 'all' || query.review_level === 'rerouted');

      const reroutedAssignedAtByQuestionId = new Map();
      let reroutedQuestionIds: ObjectId[] = [];
      if (includeRerouted) {
        const reroutedDocs = await this.ReRouteCollection.find(
          {
            reroutes: {
              $elemMatch: {
                reroutedTo: userObjectId,
                status: 'pending',
              },
            },
          },
          { projection: { questionId: 1, reroutes: 1 }, session },
        ).toArray();

        reroutedDocs.forEach(doc => {
          if (doc?.questionId) {
            const pendingReroute = doc.reroutes
              ?.filter((r: any) => r.reroutedTo?.toString() === userObjectId.toString() && r.status === 'pending')
              ?.sort((a: any, b: any) => new Date(b.reroutedAt).getTime() - new Date(a.reroutedAt).getTime())[0];
            if (pendingReroute) {
              reroutedAssignedAtByQuestionId.set(doc.questionId.toString(), pendingReroute.reroutedAt);
            }
          }
        });

        reroutedQuestionIds = reroutedDocs
          .filter(doc => doc?.questionId)
          .map(doc => new ObjectId(doc.questionId));
      }

      const reroutedQuestionIdSet = new Set(
        reroutedQuestionIds.map(id => id.toString()),
      );

      // De-duplicate in case a question is both a normal allocation and a reroute.
      const questionIdsToAttempt = Array.from(
        new Map(
          [
            ...submissions.map(sub => new ObjectId(sub?.questionId)),
            ...reroutedQuestionIds,
          ].map(id => [id.toString(), id]),
        ).values(),
      );

      const escapeRegex = (str: string) =>
        str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

      const filter: any = {
        _id: { $in: questionIdsToAttempt },
      };

      // Normal allocations must be in an open state. Rerouted questions are
      // typically already in-review/closed, so let them bypass that restriction
      // while preserving the original status filter for everything else.
      if (reroutedQuestionIdSet.size > 0) {
        filter.$or = [
          { _id: { $in: reroutedQuestionIds } },
          { status: { $nin: ['closed', 'in-review'] } },
        ];
      } else {
        filter.status = { $nin: ['closed', 'in-review'] };
      }

      // Apply preferences filters
      if (query.source && query.source !== 'all') {
        filter.source = {
          $regex: `^${escapeRegex(query.source)}$`,
          $options: 'i',
        };
      }
      if (body?.states && body.states.length > 0) {
        filter['details.state'] = { $in: body.states };
      }
      if (body?.crops && body.crops.length > 0) {
        filter['details.crop'] = { $in: body.crops };
      }

      const pipeline: any = [{ $match: filter }];

      // if (sortFilter === 'newest') {
      //   pipeline.push({$sort: {createdAt: -1}});
      // } else if (sortFilter === 'oldest') {
      //   pipeline.push({$sort: {createdAt: 1}});
      // } else if (sortFilter === 'leastResponses') {
      //   pipeline.push({$sort: {totalAnswersCount: 1}});
      // } else if (sortFilter === 'mostResponses') {
      //   pipeline.push({$sort: {totalAnswersCount: -1}});
      // }

      pipeline.push({
        $addFields: {
          priorityOrder: {
            $switch: {
              branches: [
                // AJRASAKHA / WHATSAPP
                {
                  case: {
                    $and: [
                      { $eq: ['$priority', 'critical'] },
                      { $in: ['$source', ['AJRASAKHA', 'WHATSAPP']] },
                    ],
                  },
                  then: 1,
                },
                {
                  case: {
                    $and: [
                      { $eq: ['$priority', 'high'] },
                      { $in: ['$source', ['AJRASAKHA', 'WHATSAPP']] },
                    ],
                  },
                  then: 2,
                },
                {
                  case: {
                    $and: [
                      { $eq: ['$priority', 'medium'] },
                      { $in: ['$source', ['AJRASAKHA', 'WHATSAPP']] },
                    ],
                  },
                  then: 3,
                },
                {
                  case: {
                    $and: [
                      { $eq: ['$priority', 'low'] },
                      { $in: ['$source', ['AJRASAKHA', 'WHATSAPP']] },
                    ],
                  },
                  then: 4,
                },

                // Other sources
                { case: { $eq: ['$priority', 'critical'] }, then: 5 },
                { case: { $eq: ['$priority', 'high'] }, then: 6 },
                { case: { $eq: ['$priority', 'medium'] }, then: 7 },
                { case: { $eq: ['$priority', 'low'] }, then: 8 },
              ],
              default: 9,
            },
          },
        },
      });

      pipeline.push({ $sort: { priorityOrder: 1, createdAt: 1, _id: 1 } });

      pipeline.push({ $skip: skip });
      pipeline.push({ $limit: limit });

      pipeline.push({
        $project: {
          id: { $toString: '$_id' },
          text: '$question',
          priority: '$priority',
          createdAt: '$createdAt',
          updatedAt: '$updatedAt',
          totalAnswersCount: 1,
          'details.crop': 1,
          'details.state': 1,
          source: 1,
          status: 1,
          _id: 0,
        },
      });

      const results = await this.QuestionCollection.aggregate<QuestionResponse>(
        pipeline,
        { session },
      ).toArray();
      return results.map((q: any) => {
        const isRerouted = reroutedQuestionIdSet.has(q.id);
        const assignedAt = isRerouted
          ? reroutedAssignedAtByQuestionId.get(q.id)
          : assignedAtByQuestionId.get(q.id);
        return {
          ...q,
          assignedAt: assignedAt ?? null,
          review_level_number: isRerouted
            ? 'rerouted'
            : reviewLevelByQuestionId.get(q.id) ?? 'Author',
        };
      });
    } catch (error) {
      throw new InternalServerError(
        `Failed to fetch unanswered questions: ${error}`,
      );
    }
  }

  // Builds the question details view. Without answer details (the default for the
  // details endpoint) history answers carry only the ids/flags the allocation timeline
  // needs; text, sources and reviews are fetched on demand with includeAnswerDetails.
  async getQuestionWithFullData(
    questionId: string,
    userId: string,
    isExpert: boolean,
    includeAnswerDetails = true,
  ) {
    await this.init();

    const questionObjectId = new ObjectId(questionId);

    try {
      // 1 Fetch the question
      const question = await this.QuestionCollection.findOne(
        {
          _id: questionObjectId,
        },
        { projection: { userId: 0, embedding: 0 } },
      );
      if (!question) return null;

      // 2 Fetch submissions for this question
      const submission = await this.QuestionSubmissionCollection.findOne({
        questionId: questionObjectId,
      });

      // 2.1 Fetch reroutes for this question
      const reroutes = await this.ReRouteCollection.find({
        questionId: questionObjectId,
      }).toArray();

      // 3 Collect all user IDs for lastRespondedBy
      let lastRespondedId = submission?.lastRespondedBy?.toString();

      // 3.1 Check if there's an expert_completed reroute - that becomes lastRespondedBy
      let latestExpertCompletedReroute = null;
      let latestExpertCompletedTime = null;

      reroutes?.forEach(reroute => {
        reroute.reroutes?.forEach(r => {
          if (r.status === 'rejected') {
            const updatedTime = r.updatedAt || r.reroutedAt;
            if (
              !latestExpertCompletedTime ||
              updatedTime > latestExpertCompletedTime
            ) {
              latestExpertCompletedTime = updatedTime;
              latestExpertCompletedReroute = r;
            }
          }
        });
      });

      // Update lastRespondedBy if there's an expert_completed reroute
      if (latestExpertCompletedReroute) {
        lastRespondedId = latestExpertCompletedReroute.reroutedTo?.toString();
      }

      // 4 Collect all updatedBy and answer IDs from submission histories
      const allUpdatedByIds: ObjectId[] = [];
      const allAnswerIds: ObjectId[] = [];

      submission?.history?.forEach(h => {
        if (h.updatedBy) allUpdatedByIds.push(h.updatedBy as ObjectId);
        if (h.answer) allAnswerIds.push(h.answer as ObjectId);
      });

      // 4.1 Collect answer IDs from reroutes with status "expert_completed"
      reroutes?.forEach(reroute => {
        reroute.reroutes?.forEach(r => {
          if (r.status === 'rejected' && r.answerId) {
            allAnswerIds.push(r.answerId as ObjectId);
          }
          // Also collect reroutedTo IDs for user lookup
          if (r.reroutedTo) {
            allUpdatedByIds.push(r.reroutedTo as ObjectId);
          }
          if (r.reroutedBy) {
            allUpdatedByIds.push(r.reroutedBy as ObjectId);
          }
        });
      });
      // 4.2 Remove duplicate answer IDs
      const uniqueAnswerIds = Array.from(
        new Set(allAnswerIds.map(id => id.toString())),
      ).map(id => new ObjectId(id));

      // 5 Fetch only the users this question references (history, reroutes, queue,
      // last responder). Loading the whole users collection here made every
      // question-details request slower as the user base grew.
      const relatedUserIds = [
        lastRespondedId,
        ...allUpdatedByIds.map(id => id?.toString()),
        ...(submission?.queue ?? []).map(id => id?.toString()),
      ].filter((id): id is string => !!id && ObjectId.isValid(id));
      const uniqueRelatedUserIds = Array.from(new Set(relatedUserIds)).map(
        id => new ObjectId(id),
      );
      const users = uniqueRelatedUserIds.length
        ? await this.UsersCollection.find(
          { _id: { $in: uniqueRelatedUserIds } },
          { projection: { firstName: 1, lastName: 1, email: 1, avatar: 1 } },
        ).toArray()
        : [];

      const usersMap = new Map(users.map(u => [u._id?.toString(), u]));

      // 6 Fetch all related answers and reviews. Answer embeddings are never sent to
      // the UI; without answer details only the summary fields are loaded.
      const answers = await this.AnswersCollection.find(
        { _id: { $in: uniqueAnswerIds } },
        {
          projection: includeAnswerDetails
            ? { embedding: 0 }
            : ANSWER_SUMMARY_FIELDS,
        },
      ).toArray();

      const normalizedAnswers = answers.map(a => ({
        ...a,
        _id: a._id.toString(),
        questionId: a.questionId?.toString(),
        authorId: a.authorId?.toString(),
        approvedBy: a.approvedBy?.toString(),

        modifications:
          a.modifications?.map(m => ({
            ...m,
            modifiedBy: m.modifiedBy?.toString(),
          })) ?? [],
      }));

      const answersMap = new Map(
        normalizedAnswers.map(a => [a._id?.toString(), a]),
      );

      const isAlreadySubmitted = allUpdatedByIds
        .map(id => id.toString())
        .includes(userId);

      // Fetch associated reviews and reviewer details (only shown with answer details)
      const reviews = includeAnswerDetails
        ? await this.ReviewCollection.find({
          questionId: new ObjectId(questionId),
          answerId: { $in: uniqueAnswerIds },
        })
          .sort({ createdAt: -1 })
          .toArray()
        : [];

      const reviewerIds: ObjectId[] = reviews
        .map(r => r.reviewerId.toString())
        .filter(Boolean)
        .map(id => new ObjectId(id));

      const reviewerUsers = reviewerIds.length
        ? await this.UsersCollection.find(
          { _id: { $in: reviewerIds } },
          { projection: { firstName: 1, lastName: 1, email: 1 } },
        ).toArray()
        : [];

      const reviewerMap = new Map(
        reviewerUsers.map(u => [u._id.toString(), u]),
      );

      const normalizedReviews = reviews.map(r => {
        const reviewer = reviewerMap.get(r.reviewerId?.toString());

        return {
          ...r,
          _id: r._id?.toString(),
          questionId: r.questionId?.toString(),
          answerId: r.answerId?.toString(),
          answer: answersMap.get(r.answerId.toString()),
          reviewerId: r.reviewerId?.toString(),

          reviewer: reviewer
            ? {
              _id: reviewer._id.toString(),
              firstName: isExpert
                ? getReviewerQueuePosition(
                  submission.queue,
                  reviewer._id.toString(),
                ) == 0
                  ? 'Author'
                  : `Reviewer ${getReviewerQueuePosition(
                    submission.queue,
                    reviewer._id.toString(),
                  )}`
                : reviewer.firstName + reviewer.lastName,
              email: !isExpert && reviewer.email,
            }
            : null,
        };
      });

      const reviewsByAnswer = new Map();
      normalizedReviews.forEach(r => {
        const aId = r.answerId;
        if (!reviewsByAnswer.has(aId)) reviewsByAnswer.set(aId, []);
        reviewsByAnswer.get(aId).push(r);
      });

      // 6.1 Convert reroutes to history format
      // 6.1 Convert reroutes to history format and keep only latest per answerId
      const rerouteHistoryMap = new Map();

      reroutes?.forEach(reroute => {
        reroute.reroutes?.forEach(r => {
          const answerIdKey = r.answerId?.toString();
          const updatedTime = r.updatedAt || r.reroutedAt;

          // If answerId exists and status is expert_completed, check if we should keep this one
          if (answerIdKey && r.status === 'rejected') {
            const existing = rerouteHistoryMap.get(answerIdKey);
            const existingTime = existing?.updatedAt || existing?.reroutedAt;

            // Only keep this entry if it's newer than the existing one
            if (!existing || new Date(updatedTime) > new Date(existingTime)) {
              const reroutedToUser = usersMap.get(r.reroutedTo?.toString());

              rerouteHistoryMap.set(answerIdKey, {
                updatedBy: r.reroutedTo
                  ? {
                    _id: r.reroutedTo?.toString(),
                    name: isExpert
                      ? getReviewerQueuePosition(
                        submission?.queue,
                        r.reroutedTo?.toString(),
                      ) == 0
                        ? 'Author'
                        : `Reviewer ${getReviewerQueuePosition(
                          submission?.queue,
                          r.reroutedTo?.toString(),
                        )}`
                      : reroutedToUser?.firstName,
                    email: !isExpert && reroutedToUser?.email,
                  }
                  : null,
                answer: {
                  _id: r.answerId?.toString(),
                  authorId: answersMap
                    .get(r.answerId?.toString())
                    ?.authorId?.toString(),
                  answerIteration: answersMap.get(r.answerId?.toString())
                    ?.answerIteration,
                  isFinalAnswer: answersMap.get(r.answerId?.toString())
                    ?.isFinalAnswer,
                  answer: answersMap.get(r.answerId?.toString())?.answer,
                  sources: answersMap.get(r.answerId?.toString())?.sources,
                  approvalCount: answersMap.get(r.answerId?.toString())
                    ?.approvalCount,
                  remarks: answersMap.get(r.answerId?.toString())?.remarks,
                  createdAt: answersMap.get(r.answerId?.toString())?.createdAt,
                  updatedAt: answersMap.get(r.answerId?.toString())?.updatedAt,
                  reviews: reviewsByAnswer.get(r.answerId?.toString()) || [],
                },
                status: r.status,
                reasonForRejection: r.rejectionReason || null,
                comment: r.comment,
                reroutedBy: r.reroutedBy?.toString(),
                reroutedAt: r.reroutedAt,
                updatedAt: r.updatedAt,
                isReroute: true,
              });
            }
          } else {
            // For non-expert_completed or no answerId, add all entries
            const reroutedToUser = usersMap.get(r.reroutedTo?.toString());
            const uniqueKey = `${r.reroutedTo?.toString()}_${updatedTime}`;

            rerouteHistoryMap.set(uniqueKey, {
              updatedBy: r.reroutedTo
                ? {
                  _id: r.reroutedTo?.toString(),
                  name: isExpert
                    ? getReviewerQueuePosition(
                      submission?.queue,
                      r.reroutedTo?.toString(),
                    ) == 0
                      ? 'Author'
                      : `Reviewer ${getReviewerQueuePosition(
                        submission?.queue,
                        r.reroutedTo?.toString(),
                      )}`
                    : reroutedToUser?.firstName,
                  email: !isExpert && reroutedToUser?.email,
                }
                : null,
              answer: null,
              status: r.status,
              reasonForRejection: r.rejectionReason || null,
              comment: r.comment,
              reroutedBy: r.reroutedBy?.toString(),
              reroutedAt: r.reroutedAt,
              updatedAt: r.updatedAt,
              isReroute: true,
            });
          }
        });
      });

      const rerouteHistory = Array.from(rerouteHistoryMap.values());
      const reviewTimeline = buildReviewTimeline(
        submission?.history || [],
        submission?.queue || [],
        question?.createdAt,
        question.status,
        question?.firstAllocationAt,
      );

      // 7 Populate submissions manually
      const submissionHistory =
        submission?.history?.map((h, index) => ({
          updatedBy: h.updatedBy
            ? {
              _id: h.updatedBy?.toString(),
              name: isExpert
                ? getReviewerQueuePosition(
                  submission.queue,
                  h.updatedBy?.toString(),
                ) == 0
                  ? 'Author'
                  : `Reviewer ${getReviewerQueuePosition(
                    submission.queue,
                    h.updatedBy?.toString(),
                  )}`
                : usersMap.get(h.updatedBy?.toString())?.firstName,
              email:
                !isExpert && usersMap.get(h.updatedBy?.toString())?.email,
              avatar:
                (!isExpert &&
                  usersMap.get(h.updatedBy?.toString())?.avatar) ||
                null,
            }
            : [],
          answer: h.answer
            ? {
              _id: h.answer?.toString(),
              authorId: answersMap
                .get(h.answer?.toString())
                ?.authorId?.toString(),
              answerIteration: answersMap.get(h.answer?.toString())
                ?.answerIteration,
              isFinalAnswer: answersMap.get(h.answer?.toString())
                ?.isFinalAnswer,
              answer: answersMap.get(h.answer?.toString())?.answer,
              sources: answersMap.get(h.answer?.toString())?.sources,
              approvalCount: answersMap.get(h.answer?.toString())
                ?.approvalCount,
              remarks: answersMap.get(h.answer?.toString())?.remarks,
              createdAt: answersMap.get(h.answer?.toString())?.createdAt,
              updatedAt: answersMap.get(h.answer?.toString())?.updatedAt,
              reviews: reviewsByAnswer.get(h.answer?.toString()) || [],
            }
            : null,
          status: h.status,
          //tat
          assignedAt: reviewTimeline[index]?.assignedAt || null,
          completedAt: reviewTimeline[index]?.completedAt || null,
          timeTakenMs: reviewTimeline[index]?.timeTakenMs || null,
          isCompleted: reviewTimeline[index]?.isCompleted || false,
          reasonForRejection: h.reasonForRejection,
          approvedAnswer: h.approvedAnswer?.toString(),
          rejectedAnswer: h.rejectedAnswer?.toString(),
          modifiedAnswer: h.modifiedAnswer?.toString(),
          reasonForLastModification: h.reasonForLastModification?.toString(),
          reviewId: h.reviewId?.toString(),
          isReroute: false,
          updatedAt: h.updatedAt,
        })) || [];

      // 7.1 Merge submission history with reroute history and sort by date
      const combinedHistory = [...submissionHistory, ...rerouteHistory].sort(
        (a, b) => {
          const dateA = a.updatedAt || a.reroutedAt || new Date(0);
          const dateB = b.updatedAt || b.reroutedAt || new Date(0);
          return new Date(dateA).getTime() - new Date(dateB).getTime();
        },
      );

      const populatedSubmission = {
        _id: submission?._id?.toString(),
        questionId: submission?.questionId?.toString(),
        lastRespondedBy: lastRespondedId
          ? {
            _id: lastRespondedId,
            name: isExpert
              ? getReviewerQueuePosition(
                submission?.queue,
                lastRespondedId,
              ) == 0
                ? 'Author'
                : `Reviewer ${getReviewerQueuePosition(
                  submission?.queue,
                  lastRespondedId,
                )}`
              : usersMap.get(lastRespondedId)?.firstName,
            email: !isExpert && usersMap.get(lastRespondedId)?.email,
          }
          : null,
        queue: submission?.queue?.flatMap(q => {
          const qId = q.toString();
          const u = usersMap.get(qId);
          const hasActed = submission?.history?.some(
            h =>
              h.updatedBy?.toString() === qId &&
              (!!h.answer || h.status === 'reviewed' || h.status === 'approved'),
          );
          // Skip unsubmitted queue entries whose user record no longer exists
          // so the timeline doesn't render a blank "Waiting" node.
          if (!u && !hasActed) return [];
          return [
            {
              _id: qId,
              name: isExpert
                ? getReviewerQueuePosition(submission.queue, qId) == 0
                  ? 'Author'
                  : `Reviewer ${getReviewerQueuePosition(
                    submission.queue,
                    qId,
                  )}`
                : u?.firstName || u?.email || 'Unknown Expert',
              email: !isExpert && u?.email,
            },
          ];
        }),
        authorTimeline: reviewTimeline[0],
        history: combinedHistory,
        // When the current (first-queue) expert was allocated — used by the UI to
        // show an "Assigned" time before that expert has any history entry.
        currentExpertAllocatedAt: submission?.currentExpertAllocatedAt ?? null,
        createdAt: submission?.createdAt,
        updatedAt: submission?.updatedAt,
      };

      // 7.2 If question is closed with no submission queue, fetch the final answer directly.
      // `dynamic_closed` (dynamic questions finalised via the Auditor "Notify User" flow)
      // and `duplicate_closed` (duplicate questions finalised the same way) are treated the
      // same as `closed` so their final answer shows in the timeline too.
      let closedFinalAnswer: any = null;
      if (
        (question.status === 'closed' ||
          question.status === 'dynamic_closed' ||
          question.status === 'duplicate_closed') &&
        (submission?.queue?.length ?? 0) === 0
      ) {
        const fa = await this.AnswersCollection.findOne(
          { questionId: questionObjectId, isFinalAnswer: true },
          { projection: { embedding: 0 } },
        );
        if (fa) {
          closedFinalAnswer = {
            ...fa,
            _id: fa._id?.toString(),
            questionId: fa.questionId?.toString(),
            authorId: fa.authorId?.toString(),
            approvedBy: fa.approvedBy?.toString() ?? null,
          };
        }
      }

      // 8 Attach context
      const contextId = question.contextId || '';
      let context = '';
      if (isValidObjectId(contextId.toString())) {
        const contextData = await this.ContextCollection.findOne({
          _id: contextId,
        });
        context = contextData.text || '';
      }

      // 9 Fetch reference question data if this is a duplicate
      let referenceQuestionData: {
        question: string;
        status: string;
        details: Record<string, any>;
        text: string;
        /** The reference question's approved final-answer text (shown in "Reference Question"). */
        answer: string;
        sources: {
          source: string;
          page?: string | number | null;
          sourceType?: string;
          sourceName?: string;
        }[];
      } | null = null;

      if (question.referenceQuestionId) {
        try {
          let refId: ObjectId;
          const rid = question.referenceQuestionId as any;
          if (rid instanceof ObjectId) {
            refId = rid;
          } else if (rid?.buffer?.data) {
            // stored as serialized Buffer object {buffer: {type:"Buffer", data:[...]}}
            refId = new ObjectId(Buffer.from(rid.buffer.data));
          } else if (rid?.buffer && Buffer.isBuffer(rid.buffer)) {
            // stored as BSON Binary with actual Buffer
            refId = new ObjectId(rid.buffer);
          } else {
            refId = new ObjectId(String(rid));
          }

          const [refQuestion, refFinalAnswer] = await Promise.all([
            this.QuestionCollection.findOne(
              { _id: refId },
              { projection: { question: 1, status: 1, details: 1, text: 1 } },
            ) as any,
            this.AnswersCollection.findOne(
              { questionId: refId, isFinalAnswer: true },
              { projection: { sources: 1, answer: 1 } },
            ) as any,
          ]);

          if (refQuestion) {
            referenceQuestionData = {
              question: refQuestion.question || '',
              status: refQuestion.status || '',
              details: refQuestion.details || {},
              text: refQuestion.text || '',
              answer: refFinalAnswer?.answer || '',
              sources: refFinalAnswer?.sources || [],
            };
          }
        } catch (e) {
          console.error('Failed to fetch referenceQuestionData:', e);
        }
      }

      // 10 Final assembled question
      const { aiApprovedAnswer, aiInitialAnswer, ...rest } = question;

      const result = {
        ...{
          ...rest,
          aiInitialAnswer:
            aiInitialAnswer && aiInitialAnswer.trim()
              ? aiInitialAnswer
              : aiApprovedAnswer,
          contextId: question.contextId?.toString(),
          isAutoAllocate: question.isAutoAllocate ?? true,
          referenceQuestionId: question.referenceQuestionId
            ? question.referenceQuestionId.toString()
            : undefined,
        },
        _id: question._id?.toString(),
        userId: question.userId?.toString(),
        isAlreadySubmitted,
        context,
        submission: populatedSubmission,
        referenceQuestionData,
        closedFinalAnswer,
      };

      return result;
    } catch (error) {
      console.log('Error: ', error);
      throw new InternalServerError(
        `Failed to fetch full question data: ${error}`,
      );
    }
  }

  async updateExpiredAfterFourHours(): Promise<void> {
    try {
      await this.init();
      await this.ensureIndexes();

      const now = new Date();
      const twoHoursMs = 2 * 60 * 60 * 1000;
      const oneAndHalfHoursMs = 1.5 * 60 * 60 * 1000;

      // const oneMinuteAgo = new Date(Date.now() - 1 * 60 * 1000);

      const result = await this.QuestionCollection.updateMany(
        {
          status: { $in: ['open'] },
          isOnHold: { $ne: true },
          pae_review: { $ne: true },
        },
        [
          {
            $set: {
              priority: {
                $cond: [
                  {
                    $and: [
                      {
                        $lte: [
                          {
                            $add: [
                              '$createdAt',
                              oneAndHalfHoursMs,
                              { $ifNull: ['$accumulatedHoldMs', 0] },
                            ],
                          },
                          now,
                        ],
                      },
                      {
                        $ne: ['$priority', 'critical'],
                      },
                    ],
                  },
                  'critical',
                  '$priority',
                ],
              },

              status: {
                $cond: [
                  {
                    $lte: [
                      {
                        $add: [
                          '$createdAt',
                          twoHoursMs,
                          { $ifNull: ['$accumulatedHoldMs', 0] },
                        ],
                      },
                      now,
                    ],
                  },
                  'delayed',
                  '$status',
                ],
              },

              isDelayed: {
                $cond: [
                  {
                    $lte: [
                      {
                        $add: [
                          '$createdAt',
                          twoHoursMs,
                          { $ifNull: ['$accumulatedHoldMs', 0] },
                        ],
                      },
                      now,
                    ],
                  },
                  true,
                  { $ifNull: ['$isDelayed', false] },
                ],
              },
            },
          },
        ],
      );

      console.log(
        ` Updated ${result.modifiedCount} questions to "delayed" status/ 'critical' priority.`,
      );
    } catch (error) {
      console.error('Error updating expired questions', error);
    }
  }

  async updateAutoAllocate(
    questionId: string,
    isAutoAllocate: boolean,
    session?: ClientSession,
  ): Promise<IQuestion | null> {
    try {
      await this.init();
      const autoAllocateValue =
        typeof isAutoAllocate === 'boolean' ? !isAutoAllocate : false;

      return await this.QuestionCollection.findOneAndUpdate(
        { _id: new ObjectId(questionId) },
        { $set: { isAutoAllocate: autoAllocateValue } },
        { session, returnDocument: 'after' },
      );
    } catch (error) {
      throw new InternalServerError(
        `Error while updating auto allocate field: ${error}`,
      );
    }
  }

  async getQuestionByQuestionText(
    text: string,
    session?: ClientSession,
  ): Promise<IQuestion> {
    try {
      await this.init();
      return this.QuestionCollection.findOne({ question: text }, { session });
    } catch (error) {
      throw new InternalServerError(
        `Failed to find question by text /More: ${error}`,
      );
    }
  }

  /** Bulk-replace `details.domain` on questions from a { questionId, normalizedDomain }
   *  list (one DB round trip) — the existing domain values are removed and replaced
   *  with the single standardized domain. Reports how many questions were modified and
   *  how many ids didn't match any document (or were invalid). */
  async bulkSetNormalizedDomain(
    pairs: { questionId: string; normalizedDomain: string }[],
  ): Promise<{
    total: number;
    matched: number;
    modified: number;
    notMatched: number;
    invalid: number;
  }> {
    await this.init();
    const total = pairs.length;
    const valid = pairs.filter(
      p => p.questionId && isValidObjectId(p.questionId),
    );
    const invalid = total - valid.length;
    if (!valid.length) {
      return { total, matched: 0, modified: 0, notMatched: invalid, invalid };
    }
    const ops = valid.map(p => ({
      updateOne: {
        filter: { _id: new ObjectId(p.questionId) },
        update: {
          $set: {
            // Remove existing domain values and replace with the standardized one.
            'details.domain': [p.normalizedDomain ?? ''],
            updatedAt: new Date(),
          },
        },
      },
    }));
    const res = await this.QuestionCollection.bulkWrite(ops as any);
    const matched = res.matchedCount ?? 0;
    const modified = res.modifiedCount ?? 0;
    // notMatched = valid ids that hit no document + the invalid ones.
    const notMatched = valid.length - matched + invalid;
    return { total, matched, modified, notMatched, invalid };
  }

  /** Closed questions that have no moderator recorded (moderatorId is null or missing).
   *  Used by the backfill that restores moderatorId from the final answer's approver —
   *  moderatorId is cleared when a question closes. Returns up to `limit` question ids. */
  async findClosedQuestionsWithoutModerator(limit: number): Promise<string[]> {
    await this.init();
    const safeLimit = Math.max(1, Math.min(limit || 500, 2000));
    const docs = await this.QuestionCollection.find(
      {
        $and: [
          { $or: [{ moderatorId: { $exists: false } }, { moderatorId: null }] },
          { status: 'closed' },
        ],
      },
      { projection: { _id: 1 }, limit: safeLimit },
    ).toArray();
    return docs.map(d => d._id!.toString());
  }

  /** Bulk-set moderatorId on several questions in one round trip. Invalid ids are
   *  skipped. Returns the number of questions actually modified. */
  async bulkSetModeratorId(
    pairs: { questionId: string; moderatorId: string }[],
  ): Promise<number> {
    await this.init();
    const ops = pairs
      .filter(
        p => isValidObjectId(p.questionId) && isValidObjectId(p.moderatorId),
      )
      .map(p => ({
        updateOne: {
          filter: { _id: new ObjectId(p.questionId) },
          update: {
            $set: {
              moderatorId: new ObjectId(p.moderatorId),
              updatedAt: new Date(),
            },
          },
        },
      }));
    if (!ops.length) return 0;
    const res = await this.QuestionCollection.bulkWrite(ops as any);
    return res.modifiedCount ?? 0;
  }

  async updateQuestion(
    questionId: string,
    updates: Partial<IQuestion>,
    session?: ClientSession,
    addText?: boolean,
  ): Promise<{ modifiedCount: number }> {
    try {
      await this.init();

      if (!questionId || !isValidObjectId(questionId)) {
        throw new BadRequestError('Invalid or missing questionId');
      }
      if (!updates || Object.keys(updates).length === 0) {
        throw new BadRequestError('Updates object cannot be empty');
      }

      const forbiddenFields = [
        '_id',
        'id',
        'createdAt',
        'updatedAt',
        'review_level_number',
        'submission',
        'statusOrder',
      ];

      if (!addText) {
        forbiddenFields.push('text');
      }

      for (const field of forbiddenFields) {
        delete (updates as any)[field];
      }

      if (updates.closedAt) {
        updates.closedAt = new Date(updates.closedAt);
      }

      const nextStatus = String((updates as any).status ?? '').toLowerCase();
      const isPassStatus = nextStatus === 'pass';
      if (isPassStatus) {
        const existingQuestion = await this.QuestionCollection.findOne(
          { _id: new ObjectId(questionId) },
          { projection: { passedAt: 1 }, session },
        );
        updates.isClosed = true;
        if (!existingQuestion?.passedAt) {
          updates.passedAt = new Date();
        } else {
          delete (updates as any).passedAt;
        }
      }

      if (updates.referenceQuestionId) {
        const rid = updates.referenceQuestionId as any;
        if (rid instanceof ObjectId) {
          // already correct
        } else if (rid?.buffer?.data) {
          updates.referenceQuestionId = new ObjectId(
            Buffer.from(rid.buffer.data),
          );
        } else {
          updates.referenceQuestionId = new ObjectId(String(rid));
        }
      }

      // Same normalisation for moderatorId — callers (e.g. the edit-question flow)
      // can send it back JSON-serialized as a { buffer: { data: [...] } } object;
      // coerce it to a real ObjectId so it isn't persisted as a Buffer.
      if ((updates as any).moderatorId) {
        const mid = (updates as any).moderatorId;
        if (mid instanceof ObjectId) {
          // already correct
        } else if (mid?.buffer?.data) {
          (updates as any).moderatorId = new ObjectId(Buffer.from(mid.buffer.data));
        } else {
          (updates as any).moderatorId = new ObjectId(String(mid));
        }
      }

      const contextValue = (updates as any).context;
      if (contextValue) {
        delete (updates as any).context;
      }

      // Test-question toggle: `isTesting: false` means "remove from testing" — drop
      // the flag entirely rather than persisting a `false`. `isTesting: true` is a
      // normal $set below (and the caller also sends isAutoAllocate: false alongside).
      const removeTestingFlag = (updates as any).isTesting === false;
      if (removeTestingFlag) {
        delete (updates as any).isTesting;
      }

      const updateOperation: any = { $set: { ...updates, updatedAt: new Date() } };

      if (removeTestingFlag) {
        updateOperation.$unset = { ...(updateOperation.$unset || {}), isTesting: '' };
      }

      if (contextValue) {
        const q = await this.QuestionCollection.findOne(
          { _id: new ObjectId(questionId) },
          { session },
        );
        if (q && q.contextId) {
          await this.ContextCollection.updateOne(
            { _id: q.contextId },
            { $set: { text: contextValue } },
            { session },
          );
        }
        // Unset the context field from the question document to ensure it uses the one from context collection
        (updateOperation as any).$unset = {
          ...((updateOperation as any).$unset || {}),
          context: 1,
        };
      }

      const result = await this.QuestionCollection.updateOne(
        { _id: new ObjectId(questionId) },
        updateOperation,
        { session },
      );

      // Keep the denormalised status on any moderator holding this question in sync.
      if (updates.status) {
        await this.syncModeratorAssignedStatus(questionId, updates.status, session);
      }

      if (updates.status === 'in-review') {
        const submission = await this.QuestionSubmissionCollection.findOne(
          { questionId: new ObjectId(questionId) },
          { session },
        );

        if (submission) {
          const history = submission.history || [];
          const queue = submission.queue || [];

          const lastHistory = history.at(-1);
          const lastUpdatedById = lastHistory?.updatedBy?.toString();

          if (lastUpdatedById && queue.length > 0) {
            const currentIndex = queue.findIndex(
              (id: any) => id?.toString() === lastUpdatedById,
            );

            //  If found, remove all users that come after this index
            if (currentIndex !== -1 && currentIndex < queue?.length - 1) {
              const remainingQueue = queue?.slice(0, currentIndex + 1);

              await this.QuestionSubmissionCollection.updateOne(
                { questionId: new ObjectId(questionId) },
                { $set: { queue: remainingQueue } },
                { session },
              );
            }
          }
        }
      }

      return { modifiedCount: result.modifiedCount };
    } catch (error) {
      throw new InternalServerError(
        `Error while updating Question: More info: ${error}`,
      );
    }
  }

  async updateThreadId(
    questionId: string,
    threadId: string,
    session?: ClientSession,
  ): Promise<{ modifiedCount: number }> {
    try {
      await this.init();
      if (!questionId || !isValidObjectId(questionId)) {
        throw new BadRequestError('Invalid or missing questionId');
      }
      if (!threadId) {
        throw new BadRequestError('Invalid or missing threadId');
      }
      return await this.QuestionCollection.updateOne(
        { _id: new ObjectId(questionId) },
        { $set: { threadId: threadId, updatedAt: new Date() } },
        { session },
      );
    } catch (error) {
      throw new InternalServerError(
        `Error while updating thread ID: More info: ${error}`,
      );
    }
  }

  async deleteQuestion(
    questionId: string,
    session?: ClientSession,
  ): Promise<{ deletedCount: number }> {
    try {
      await this.init();

      if (!questionId || !isValidObjectId(questionId)) {
        throw new BadRequestError('Invalid or missing questionId');
      }

      const result = await this.QuestionCollection.deleteOne(
        { _id: new ObjectId(questionId) },
        { session },
      );
      const result1 = await this.ReRouteCollection.deleteOne(
        { questionId: new ObjectId(questionId) },
        { session },
      );

      return { deletedCount: result.deletedCount };
    } catch (error) {
      throw new InternalServerError(
        `Error while deleting Question::, More/ ${error}`,
      );
    }
  }

  async getAllocatedQuestionPage(
    userId: string,
    questionId: string,
    session?: ClientSession,
  ): Promise<number> {
    await this.init();

    const userObjectId = new ObjectId(userId);
    const questionObjectId = new ObjectId(questionId);

    // 1. Fetch submissions to know what questions are assigned to this user
    const submissions = await this.QuestionSubmissionCollection.aggregate([
      { $match: submissionsPossiblyWaitingOn(userObjectId) },
      {
        $addFields: {
          lastHistory: { $arrayElemAt: ['$history', -1] },
          historyCount: { $size: { $ifNull: ['$history', []] } },
          firstInQueue: { $arrayElemAt: ['$queue', 0] },
        },
      },
      {
        $match: {
          $or: [
            {
              'lastHistory.updatedBy': userObjectId,
              'lastHistory.status': 'in-review',
              $or: [
                { 'lastHistory.answer': { $exists: false } },
                { 'lastHistory.answer': null },
                { 'lastHistory.answer': '' },
              ],
            },
            {
              historyCount: 0,
              firstInQueue: userObjectId,
            },
          ],
        },
      },
    ]).toArray();

    const questionIdsToAttempt = submissions.map(
      sub => new ObjectId(sub.questionId),
    );

    // 2. Same match filter as your main query
    const filter: any = {
      status: { $in: ['open', 'delayed'] },
      _id: { $in: questionIdsToAttempt },
    };

    // 3. Recreate the same sorting pipeline
    const sortedQuestions = await this.QuestionCollection.aggregate([
      { $match: filter },
      {
        $addFields: {
          priorityOrder: {
            $switch: {
              branches: [
                { case: { $eq: ['$priority', 'critical'] }, then: 1 },
                { case: { $eq: ['$priority', 'high'] }, then: 2 },
                { case: { $eq: ['$priority', 'medium'] }, then: 3 },
                { case: { $eq: ['$priority', 'low'] }, then: 4 },
              ],
              default: 5,
            },
          },
        },
      },
      { $sort: { priorityOrder: 1, createdAt: 1, _id: 1 } },
      { $project: { _id: 1 } },
    ]).toArray();

    const index = sortedQuestions.findIndex(
      q => q._id.toString() === questionId,
    );

    if (index === -1) return 1;

    const limit = 10;
    return Math.floor(index / limit) + 1;
  }

  async insertMany(
    questions: IQuestion[],
    session?: ClientSession,
  ): Promise<string[]> {
    await this.init();
    if (!Array.isArray(questions) || questions.length === 0) return [];
    try {
      const result = await this.QuestionCollection.insertMany(questions, { session });
      if (!result.acknowledged) {
        throw new InternalServerError('Failed to insert questions');
      }
      const ids = Object.values(result.insertedIds).map((id: any) =>
        id.toString(),
      );
      return ids;
    } catch (error: any) {
      throw new InternalServerError(
        error?.message || 'Failed to insertMany questions',
      );
    }
  }

  async updateQuestionStatus(
    id: string,
    status: string,
    errorMessage?: string,
    session?: ClientSession,
  ): Promise<void> {
    await this.init();
    const update: any = { status, updatedAt: new Date() };
    const nextStatus = String(status).toLowerCase();
    if (nextStatus === 'pass') {
      update.isClosed = true;
      const existingQuestion = await this.QuestionCollection.findOne(
        { _id: new ObjectId(id) },
        { projection: { passedAt: 1 }, session },
      );
      if (!existingQuestion?.passedAt) {
        update.passedAt = update.updatedAt;
      }
    }
    if (errorMessage) update.errorMessage = errorMessage;
    await this.QuestionCollection.updateOne(
      { _id: new ObjectId(id) },
      { $set: update },
      { session },
    );

    // Keep the denormalised status on any moderator holding this question in sync.
    await this.syncModeratorAssignedStatus(id, status as QuestionStatus, session);
  }

  /** Updates the denormalised status on whichever moderator currently holds this
   *  question in their assignedQuestionIds array (a question is held by at most one).
   *  No-op when no moderator holds it. Called from every question status-write path so
   *  the cron's free/busy decision stays accurate (e.g. in-review → re-routed frees the
   *  moderator; re-routed → in-review makes them busy again). */
  private async syncModeratorAssignedStatus(
    questionId: string,
    status: QuestionStatus,
    session?: ClientSession,
  ): Promise<void> {
    // Best-effort: this is a denormalised cache for free/busy. A failure here must not
    // break the primary question-status update; it self-heals on the next transition.
    try {
      await this.init();
      const qid = new ObjectId(questionId);
      await this.UsersCollection.updateOne(
        { 'assignedQuestionIds.questionId': qid } as any,
        {
          $set: {
            'assignedQuestionIds.$[entry].status': status,
            updatedAt: new Date(),
          },
        } as any,
        { arrayFilters: [{ 'entry.questionId': qid }], session },
      );
    } catch (err: any) {
      console.error(
        `[assignedQuestionIds] Failed to sync status for question ${questionId}:`,
        err?.message,
      );
    }
  }

  async getQuestionsByStatus(
    status: QuestionStatus,
    session?: ClientSession,
  ): Promise<IQuestion[]> {
    await this.init();
    return await this.QuestionCollection.find({ status }, { session }).toArray();
  }

  async getClosedQuestionsCount(isTrainingUser?: boolean, isAdmin?: boolean, session?: ClientSession): Promise<number> {
    await this.init();
    return await this.QuestionCollection.countDocuments(
      {
        status: 'closed',
        ...(!isAdmin && {
          ...(isTrainingUser
            ? { isTrainingQuestion: true }
            : {
              $or: [
                { isTrainingQuestion: false },
                { isTrainingQuestion: { $exists: false } },
              ],
            }),
        }),
      },
      { session },
    );
  }

  async getYearAnalytics(
    goldenDataSelectedYear: string,
    customStartTime?: string,
    customEndTime?: string,
    isTrainingUser?: boolean,
    isAdmin?: boolean,
    session?: ClientSession,
  ): Promise<{
    yearData: GoldenDatasetEntry[];
    totalEntriesByType: number;
    totalVerifiedByType: number;
    moderatorBreakdown?: { moderatorName: string; count: number, moderatorHours?: number, auditorHours?: number, gateKeeperHours?: number }[];
    questionSourceBreakdown?: { whatsapp: number; ajrasakha: number };
    questionsAnsweredWithin120Min?: { whatsapp: number; ajrasakha: number };
    averageResponseTime?: { whatsapp: number; ajrasakha: number };
    questionsAnsweredAfter120Min?: { whatsapp: number; ajrasakha: number };
    questionStateBreakdown?: QuestionStateBreakdownBySource;
    paeMetrics?: { assigned: number; submitted: number; closed: number };
  }> {
    await this.init();
    const selectedYearNum = Number(goldenDataSelectedYear);

    const startDate = new Date(selectedYearNum, 0, 1);
    const endDate = new Date(selectedYearNum + 1, 0, 1);

    // Build match condition with optional time filtering
    const matchCondition: any = {
      createdAt: { $gte: startDate, $lt: endDate },
      status: { $ne: 'pass' },
      ...(!isAdmin &&
        (isTrainingUser
          ? { isTrainingQuestion: true }
          : { isTrainingQuestion: { $ne: true } })),
    };

    const closedMatchCondition: any = {
      status: 'closed',
      closedAt: {
        $gte: startDate,
        $lt: endDate,
      },
      ...(!isAdmin &&
        (isTrainingUser
          ? { isTrainingQuestion: true }
          : { isTrainingQuestion: { $ne: true } })),
    };

    // Add time filtering if provided
    if (customStartTime && customEndTime) {
      const [startHour, startMinute] = customStartTime.split(':').map(Number);
      const [endHour, endMinute] = customEndTime.split(':').map(Number);

      matchCondition.$expr = {
        $and: [
          {
            $gte: [
              {
                $add: [
                  {
                    $multiply: [
                      { $hour: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
                      60,
                    ],
                  },
                  { $minute: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
                ],
              },
              startHour * 60 + startMinute,
            ],
          },
          {
            $lte: [
              {
                $add: [
                  {
                    $multiply: [
                      { $hour: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
                      60,
                    ],
                  },
                  { $minute: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
                ],
              },
              endHour * 60 + endMinute,
            ],
          },
        ],
      };

      closedMatchCondition.$expr = {
        $and: [
          {
            $gte: [
              {
                $add: [
                  {
                    $multiply: [
                      {
                        $hour: {
                          date: '$closedAt',
                          timezone: 'Asia/Kolkata',
                        },
                      },
                      60,
                    ],
                  },
                  {
                    $minute: {
                      date: '$closedAt',
                      timezone: 'Asia/Kolkata',
                    },
                  },
                ],
              },
              startHour * 60 + startMinute,
            ],
          },
          {
            $lte: [
              {
                $add: [
                  {
                    $multiply: [
                      {
                        $hour: {
                          date: '$closedAt',
                          timezone: 'Asia/Kolkata',
                        },
                      },
                      60,
                    ],
                  },
                  {
                    $minute: {
                      date: '$closedAt',
                      timezone: 'Asia/Kolkata',
                    },
                  },
                ],
              },
              endHour * 60 + endMinute,
            ],
          },
        ],
      };
    }

    const yearData = await this.QuestionCollection.aggregate(
      [
        {
          $match: matchCondition,
        },
        {
          $group: {
            _id: { month: { $month: '$createdAt' } },
            totalEntries: { $sum: 1 },
            totalVerified: {
              $sum: { $cond: [{ $eq: ['$status', 'closed'] }, 1, 0] },
            },
          },
        },
        { $sort: { '_id.month': 1 } },
      ],
      { session },
    ).toArray();

    const formattedMonths = [
      'Jan',
      'Feb',
      'Mar',
      'Apr',
      'May',
      'Jun',
      'Jul',
      'Aug',
      'Sep',
      'Oct',
      'Nov',
      'Dec',
    ];

    const formattedData: GoldenDatasetEntry[] = Array.from(
      { length: 12 },
      (_, i) => {
        const match = yearData.find(m => m._id.month === i + 1);
        return {
          month: formattedMonths[i],
          // entries: 0,
          // verified: match?.totalClosed ?? 0,
          entries: match?.totalEntries ?? 0,
          verified: match?.totalVerified ?? 0,
        };
      },
    );

    const [closedStats] = await this.QuestionCollection.aggregate(
      [
        {
          $match: closedMatchCondition,
        },
        {
          $count: 'totalVerified',
        },
      ],
      { session },
    ).toArray();
    const totalEntriesByType = formattedData.reduce(
      (sum, m) => sum + m.entries,
      0,
    );

    const totalVerifiedByType = closedStats?.totalVerified ?? 0;
    const { moderatorBreakdown } = await this.getTodayApproved(
      isTrainingUser,
      isAdmin,
      session,
      startDate,
      endDate,
    );
    const questionSourceBreakdown = await this.getQuestionSourceBreakdown(
      session,
      startDate,
      endDate,
      customStartTime,
      customEndTime,
    );
    const questionsAnsweredWithin120Min =
      await this.getQuestionsAnsweredWithin120Minutes(
        session,
        startDate,
        endDate,
        customStartTime,
        customEndTime,
      );
    const averageResponseTime = await this.getAverageResponseTime(
      session,
      startDate,
      endDate,
      customStartTime,
      customEndTime,
    );
    const questionsAnsweredAfter120Min =
      await this.getQuestionsAnsweredAfter120Minutes(
        session,
        startDate,
        endDate,
      );
    const questionStateBreakdown = await this.getQuestionStateBreakdown(
      session,
      startDate,
      endDate,
    );
    const paeMetrics = await this.getPAEMetrics(
      session,
      startDate,
      endDate,
      customStartTime,
      customEndTime,
      isTrainingUser,
      isAdmin
    );
    return {
      yearData: formattedData,
      totalEntriesByType,
      totalVerifiedByType,
      moderatorBreakdown,
      questionSourceBreakdown,
      questionsAnsweredWithin120Min,
      averageResponseTime,
      questionsAnsweredAfter120Min,
      questionStateBreakdown,
      paeMetrics,
    };
  }

  /**
   * get yearly analytics.
   * @param session -MongoDB client session for transactions.
   * @returns A promise that resolves to question document
   */
  async getTodayApproved(
    isTrainingUser?: boolean,
    isAdmin?: boolean,
    session?: ClientSession,
    startDate?: Date,
    endDate?: Date,
  ): Promise<{
    todayApproved: number;
    moderatorBreakdown?: { moderatorName: string; count: number; closedCount?: number; dynamicClosedCount?: number; duplicateClosedCount?: number; moderatorHours?: number, auditorHours?: number, gateKeeperHours?: number }[];
  }> {
    await this.init();

    let start = startDate;
    let end = endDate;
    const now = new Date();

    if (!start || !end) {
      start = new Date();
      start.setHours(0, 0, 0, 0);
      end = new Date(start);
      end.setDate(end.getDate() + 1);
    }

    // Get moderator breakdown
    const moderatorBreakdown = (await this.QuestionCollection.aggregate(
      [
        // Start from CLOSED questions, NOT answers. The old answer-first pipeline
        // counted orphaned final answers whose question was deleted (question got
        // deleted but the answer didn't), inflating the counts. Starting from the
        // questions collection means a deleted question simply can't be counted.
        {
          $match: {
            closedAt: { $gte: start, $lt: end },
            status: { $in: ['closed', 'dynamic_closed', 'duplicate_closed'] },
            ...(!isAdmin &&
              (isTrainingUser
                ? { isTrainingQuestion: true }
                : { isTrainingQuestion: { $ne: true } })),
          },
        },

        // Look up this question's FINAL answer and its approver — the person who
        // closed it, moderator OR auditor. Take the most recent one so each closed
        // question is credited exactly once.
        {
          $lookup: {
            from: 'answers',
            let: { qid: '$_id' },
            pipeline: [
              {
                $match: {
                  $expr: {
                    $and: [
                      { $eq: ['$questionId', '$$qid'] },
                      { $eq: ['$isFinalAnswer', true] },
                    ],
                  },
                  approvedBy: { $exists: true, $ne: null },
                },
              },
              { $sort: { updatedAt: -1 } },
              { $limit: 1 },
            ],
            as: 'finalAnswer',
          },
        },

        // Drop closed questions with no final answer / no approver.
        {
          $unwind: {
            path: '$finalAnswer',
            preserveNullAndEmptyArrays: false,
          },
        },

        // Group by the approver (from the final answer), with per-close-status counts.
        {
          $group: {
            _id: '$finalAnswer.approvedBy',
            count: { $sum: 1 },
            closedCount: {
              $sum: { $cond: [{ $eq: ['$status', 'closed'] }, 1, 0] },
            },
            dynamicClosedCount: {
              $sum: { $cond: [{ $eq: ['$status', 'dynamic_closed'] }, 1, 0] },
            },
            duplicateClosedCount: {
              $sum: { $cond: [{ $eq: ['$status', 'duplicate_closed'] }, 1, 0] },
            },
          },
        },

        // Lookup moderator details
        {
          $lookup: {
            from: 'users',
            localField: '_id',
            foreignField: '_id',
            as: 'moderator',
          },
        },

        {
          $unwind: {
            path: '$moderator',
            preserveNullAndEmptyArrays: false,
          },
        },

        // Lookup moderator role history
        {
          $lookup: {
            from: 'user_role_history',
            let: {
              moderatorId: '$_id',
              reportStart: start,
              reportEnd: end,
              currentTime: now,
            },
            pipeline: [
              {
                $match: {
                  $expr: {
                    $and: [
                      { $eq: ['$userId', '$$moderatorId'] },
                      {
                        $in: ['$role', ['moderator', 'auditor', 'gate_keeper']],
                      },
                      {
                        $eq: [
                          { $ifNull: ['$isBlocked', false] },
                          false,
                        ],
                      },

                      // Role started before report ended
                      { $lt: ['$from', '$$reportEnd'] },

                      // Role ended after report started OR is still active
                      {
                        $or: [
                          { $eq: ['$to', null] },
                          { $gt: ['$to', '$$reportStart'] },
                        ],
                      },
                    ],
                  },
                },
              },
              {
                $project: {
                  role: 1,
                  hours: {
                    $divide: [
                      {
                        $subtract: [
                          // Effective end
                          {
                            $min: [
                              {
                                $ifNull: ['$to', '$$currentTime'],
                              },
                              '$$reportEnd',
                            ],
                          },

                          // Effective start
                          {
                            $max: [
                              '$from',
                              '$$reportStart',
                            ],
                          },
                        ],
                      },
                      1000 * 60 * 60,
                    ],
                  },
                },
              },
              {
                $group: {
                  _id: '$role',
                  hours: {
                    $sum: '$hours',
                  },
                },
              },
            ],
            as: 'roleHistory',
          },
        },

        {
          $project: {
            _id: 0,
            moderatorName: {
              $concat: [
                '$moderator.firstName',
                ' ',
                { $ifNull: ['$moderator.lastName', ''] },
              ],
            },
            count: 1,
            closedCount: 1,
            dynamicClosedCount: 1,
            duplicateClosedCount: 1,

            moderatorHours: {
              $round: [
                {
                  $ifNull: [
                    {
                      $first: {
                        $map: {
                          input: {
                            $filter: {
                              input: '$roleHistory',
                              as: 'r',
                              cond: { $eq: ['$$r._id', 'moderator'] },
                            },
                          },
                          as: 'r',
                          in: '$$r.hours',
                        },
                      },
                    },
                    0,
                  ],
                },
                2,
              ],
            },

            auditorHours: {
              $round: [
                {
                  $ifNull: [
                    {
                      $first: {
                        $map: {
                          input: {
                            $filter: {
                              input: '$roleHistory',
                              as: 'r',
                              cond: { $eq: ['$$r._id', 'auditor'] },
                            },
                          },
                          as: 'r',
                          in: '$$r.hours',
                        },
                      },
                    },
                    0,
                  ],
                },
                2,
              ],
            },

            gateKeeperHours: {
              $round: [
                {
                  $ifNull: [
                    {
                      $first: {
                        $map: {
                          input: {
                            $filter: {
                              input: '$roleHistory',
                              as: 'r',
                              cond: { $eq: ['$$r._id', 'gate_keeper'] },
                            },
                          },
                          as: 'r',
                          in: '$$r.hours',
                        },
                      },
                    },
                    0,
                  ],
                },
                2,
              ],
            },
          },
        },

        {
          $sort: {
            count: -1,
          },
        },
      ],
      { session },
    ).toArray()) as {
      moderatorName: string;
      count: number;
      closedCount: number;
      dynamicClosedCount: number;
      duplicateClosedCount: number;
      moderatorHours: number;
      auditorHours: number;
      gateKeeperHours: number;
    }[];
    // todayApproved counts ONLY questions closed as plain 'closed' (Push to GDB) —
    // not the Notify-User closes (dynamic_closed / duplicate_closed). Compute it as a
    // DIRECT count of closed questions in the window (not the by-approver breakdown
    // sum) so it isn't undercounted when a closed question has no attributable final
    // answer / approver — those are dropped from the per-approver breakdown but must
    // still be counted in the total.
    const totalApproved = await this.QuestionCollection.countDocuments({
      status: 'closed',
      closedAt: { $gte: start, $lt: end },
      ...(!isAdmin &&
        (isTrainingUser
          ? { isTrainingQuestion: true }
          : { isTrainingQuestion: { $ne: true } })),
    } as any);

    return {
      todayApproved: totalApproved,
      moderatorBreakdown: moderatorBreakdown,
    };
  }

  /** Diagnostic: closed questions in a window vs their answers. Surfaces the
   *  "count mismatch" — closed questions that DON'T have a final answer with a valid
   *  ObjectId `approvedBy` (the ones dropped from the moderator breakdown), with the
   *  reason (no answers / no final answer / final answer missing approver / approvedBy
   *  stored as a non-ObjectId). */
  async getClosedAnswerMismatch(
    startDate: Date,
    endDate: Date,
  ): Promise<{
    window: { start: Date; end: Date };
    totalClosed: number;
    matched: number;
    mismatched: number;
    items: any[];
  }> {
    await this.init();
    const rows = (await this.QuestionCollection.aggregate([
      { $match: { status: 'closed', closedAt: { $gte: startDate, $lt: endDate } } },
      {
        $lookup: {
          from: 'answers',
          localField: '_id',
          foreignField: 'questionId',
          as: 'answers',
        },
      },
      {
        $addFields: {
          totalAnswers: { $size: '$answers' },
          finalAnswers: {
            $filter: {
              input: '$answers',
              as: 'a',
              cond: { $eq: ['$$a.isFinalAnswer', true] },
            },
          },
        },
      },
      {
        $addFields: {
          // Final answers that have a proper ObjectId approvedBy — what the breakdown counts.
          finalWithObjectIdApprover: {
            $filter: {
              input: '$finalAnswers',
              as: 'a',
              cond: {
                $and: [
                  { $ne: [{ $ifNull: ['$$a.approvedBy', null] }, null] },
                  { $eq: [{ $type: '$$a.approvedBy' }, 'objectId'] },
                ],
              },
            },
          },
        },
      },
      {
        $project: {
          _id: 1,
          question: 1,
          source: 1,
          status: 1,
          closedBy: 1,
          closedAt: 1,
          moderatorId: 1,
          totalAnswers: 1,
          finalAnswerCount: { $size: '$finalAnswers' },
          finalWithApproverCount: { $size: '$finalWithObjectIdApprover' },
          // approvedBy value + BSON type on each final answer, to spot string ids.
          finalAnswerApprovers: {
            $map: {
              input: '$finalAnswers',
              as: 'a',
              in: {
                approvedBy: '$$a.approvedBy',
                approvedByType: { $type: '$$a.approvedBy' },
                status: '$$a.status',
              },
            },
          },
          isMatched: { $gt: [{ $size: '$finalWithObjectIdApprover' }, 0] },
        },
      },
      { $sort: { closedAt: 1 } },
    ]).toArray()) as any[];

    const mismatchedItems = rows.filter(r => !r.isMatched);
    return {
      window: { start: startDate, end: endDate },
      totalClosed: rows.length,
      matched: rows.length - mismatchedItems.length,
      mismatched: mismatchedItems.length,
      items: mismatchedItems,
    };
  }

  async getQuestionSourceBreakdown(
    session?: ClientSession,
    startDate?: Date,
    endDate?: Date,
    customStartTime?: string,
    customEndTime?: string,
  ): Promise<{ whatsapp: number; ajrasakha: number }> {
    await this.init();

    const matchCondition: any = { status: { $ne: 'pass' } };
    /* if (startDate && endDate) {
       matchCondition.createdAt = { $gte: startDate, $lt: endDate };
     }*/
    const parsedStartDate = startDate ? new Date(startDate) : undefined;
    const parsedEndDate = endDate ? new Date(endDate) : undefined;

    if (parsedStartDate && parsedEndDate) {
      matchCondition.createdAt = {
        $gte: parsedStartDate,
        $lt: parsedEndDate,
      };
    }

    // Add time filtering if provided
    if (customStartTime && customEndTime) {
      const [startHour, startMinute] = customStartTime.split(':').map(Number);
      const [endHour, endMinute] = customEndTime.split(':').map(Number);

      matchCondition.$expr = {
        $and: [
          {
            $gte: [
              {
                $add: [
                  {
                    $multiply: [
                      { $hour: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
                      60,
                    ],
                  },
                  { $minute: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
                ],
              },
              startHour * 60 + startMinute,
            ],
          },
          {
            $lte: [
              {
                $add: [
                  {
                    $multiply: [
                      { $hour: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
                      60,
                    ],
                  },
                  { $minute: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
                ],
              },
              endHour * 60 + endMinute,
            ],
          },
        ],
      };
    }

    const sourceBreakdown = (await this.QuestionCollection.aggregate(
      [
        ...(Object.keys(matchCondition).length > 0
          ? [{ $match: matchCondition }]
          : []),
        {
          $group: {
            _id: '$source',
            count: { $sum: 1 },
          },
        },
      ],
      { session },
    ).toArray()) as { _id: string; count: number }[];

    const whatsapp =
      sourceBreakdown.find(s => s._id?.toLowerCase() === 'whatsapp')?.count ??
      0;
    const ajrasakha =
      sourceBreakdown.find(s => s._id?.toLowerCase() === 'ajrasakha')?.count ??
      0;

    return { whatsapp, ajrasakha };
  }

  async getQuestionsAnsweredWithin120Minutes(
    session?: ClientSession,
    startDate?: Date,
    endDate?: Date,
    customStartTime?: string,
    customEndTime?: string,
  ): Promise<{ whatsapp: number; ajrasakha: number }> {
    await this.init();

    const matchCondition: any = {
      status: 'closed',
      closedAt: { $exists: true },
      createdAt: { $exists: true },
    };

    if (startDate && endDate) {
      // Filter by both createdAt and closedAt in IST format
      matchCondition.$or = [
        {
          createdAt: {
            $gte: new Date(
              `${startDate.toISOString().split('T')[0]}T00:00:00.000+05:30`,
            ),
            $lt: new Date(
              `${endDate.toISOString().split('T')[0]}T23:59:59.999+05:30`,
            ),
          },
        },
        {
          closedAt: {
            $gte: new Date(
              `${startDate.toISOString().split('T')[0]}T00:00:00.000+05:30`,
            ),
            $lt: new Date(
              `${endDate.toISOString().split('T')[0]}T23:59:59.999+05:30`,
            ),
          },
        },
      ];
    }

    // Add time filtering if provided
    if (customStartTime && customEndTime) {
      const [startHour, startMinute] = customStartTime.split(':').map(Number);
      const [endHour, endMinute] = customEndTime.split(':').map(Number);

      matchCondition.$expr = {
        $and: [
          {
            $gte: [
              {
                $add: [
                  {
                    $multiply: [
                      { $hour: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
                      60,
                    ],
                  },
                  { $minute: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
                ],
              },
              startHour * 60 + startMinute,
            ],
          },
          {
            $lte: [
              {
                $add: [
                  {
                    $multiply: [
                      { $hour: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
                      60,
                    ],
                  },
                  { $minute: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
                ],
              },
              endHour * 60 + endMinute,
            ],
          },
        ],
      };
    }

    const result = (await this.QuestionCollection.aggregate(
      [
        { $match: matchCondition },
        {
          $addFields: {
            timeTakenMinutes: {
              $divide: [{ $subtract: ['$closedAt', '$createdAt'] }, 60000],
            },
          },
        },
        {
          $match: {
            timeTakenMinutes: { $lte: 120 },
          },
        },
        {
          $group: {
            _id: '$source',
            count: { $sum: 1 },
          },
        },
      ],
      { session },
    ).toArray()) as { _id: string; count: number }[];

    const whatsapp =
      result.find(s => s._id?.toLowerCase() === 'whatsapp')?.count ?? 0;
    const ajrasakha =
      result.find(s => s._id?.toLowerCase() === 'ajrasakha')?.count ?? 0;

    return { whatsapp, ajrasakha };
  }

  //get questions answered after 120 minutes
  async getQuestionsAnsweredAfter120Minutes(
    session?: ClientSession,
    startDate?: Date,
    endDate?: Date,
  ): Promise<{ whatsapp: number; ajrasakha: number }> {
    await this.init();

    const matchCondition: any = {
      status: 'closed',
      closedAt: { $exists: true },
      createdAt: { $exists: true },
    };

    if (startDate && endDate) {
      matchCondition.createdAt = { $gte: startDate, $lt: endDate };
    }

    const result = (await this.QuestionCollection.aggregate(
      [
        { $match: matchCondition },
        {
          $addFields: {
            timeTakenMinutes: {
              $divide: [{ $subtract: ['$closedAt', '$createdAt'] }, 60000],
            },
          },
        },
        {
          $match: {
            timeTakenMinutes: { $gt: 120 },
          },
        },
        {
          $group: {
            _id: '$source',
            count: { $sum: 1 },
          },
        },
      ],
      { session },
    ).toArray()) as { _id: string; count: number }[];

    const whatsapp =
      result.find(s => s._id?.toLowerCase() === 'whatsapp')?.count ?? 0;
    const ajrasakha =
      result.find(s => s._id?.toLowerCase() === 'ajrasakha')?.count ?? 0;

    return { whatsapp, ajrasakha };
  }

  //get questions state breakedown
  async getQuestionStateBreakdown(
    session?: ClientSession,
    startDate?: Date,
    endDate?: Date,
  ): Promise<QuestionStateBreakdownBySource> {
    await this.init();

    const matchCondition: any = { status: { $ne: 'pass' } };
    if (startDate && endDate) {
      matchCondition.createdAt = { $gte: startDate, $lt: endDate };
    }

    const stateBreakdown = (await this.QuestionCollection.aggregate(
      [
        ...(Object.keys(matchCondition).length > 0
          ? [{ $match: matchCondition }]
          : []),
        {
          $group: {
            _id: {
              source: '$source',
              status: '$status',
            },
            count: { $sum: 1 },
          },
        },
      ],
      { session },
    ).toArray()) as { _id: { source?: string; status?: string }; count: number }[];

    const buildBreakdown = (sourceName: 'whatsapp' | 'ajrasakha') => {
      const sourceKey = sourceName.toUpperCase();
      const getCount = (status: string) =>
        stateBreakdown.find(
          item =>
            item._id?.source?.toUpperCase() === sourceKey &&
            item._id?.status?.toLowerCase() === status,
        )?.count ?? 0;

      return [
        { status: 'open', count: getCount('open') },
        { status: 'pass', count: getCount('pass') },
        { status: 'delayed', count: getCount('delayed') },
      ];
    };

    return {
      whatsapp: buildBreakdown('whatsapp'),
      ajrasakha: buildBreakdown('ajrasakha'),
    };
  }

  async getAverageResponseTime(
    session?: ClientSession,
    startDate?: Date,
    endDate?: Date,
    customStartTime?: string,
    customEndTime?: string,
  ): Promise<{ whatsapp: number; ajrasakha: number }> {
    await this.init();

    const matchCondition: any = {
      status: 'closed',
      createdAt: { $exists: true },
      closedAt: { $exists: true },
    };

    if (startDate && endDate) {
      /* const startOfDay = new Date(
        `${startDate.toISOString().split('T')[0]}T00:00:00.000+05:30`
      );

      const endOfDay = new Date(
        `${endDate.toISOString().split('T')[0]}T23:59:59.999+05:30`
      );*/
      const startOfDay = new Date(startDate);
      startOfDay.setHours(0, 0, 0, 0);

      const endOfDay = new Date(endDate);
      endOfDay.setHours(23, 59, 59, 999);

      matchCondition.createdAt = {
        $gte: startOfDay,
        $lte: endOfDay,
      };
      matchCondition.closedAt = {
        $gte: startOfDay,
        $lte: endOfDay,
      };
    }

    /**
     * Optional Time Filter (IST)
     * Filters based on CREATED TIME
     */
    if (customStartTime && customEndTime) {
      const [startHour, startMinute] = customStartTime.split(':').map(Number);

      const [endHour, endMinute] = customEndTime.split(':').map(Number);

      const startTotalMinutes = startHour * 60 + startMinute;
      const endTotalMinutes = endHour * 60 + endMinute;

      matchCondition.$expr = {
        $and: [
          {
            $gte: [
              {
                $add: [
                  {
                    $multiply: [
                      {
                        $hour: {
                          date: '$createdAt',
                          timezone: 'Asia/Kolkata',
                        },
                      },
                      60,
                    ],
                  },
                  {
                    $minute: {
                      date: '$createdAt',
                      timezone: 'Asia/Kolkata',
                    },
                  },
                ],
              },
              startTotalMinutes,
            ],
          },
          {
            $lte: [
              {
                $add: [
                  {
                    $multiply: [
                      {
                        $hour: {
                          date: '$createdAt',
                          timezone: 'Asia/Kolkata',
                        },
                      },
                      60,
                    ],
                  },
                  {
                    $minute: {
                      date: '$createdAt',
                      timezone: 'Asia/Kolkata',
                    },
                  },
                ],
              },
              endTotalMinutes,
            ],
          },
        ],
      };
    }

    const pipeline = [
      /**
       * STEP 1: Match records
       */
      {
        $match: matchCondition,
      },

      /**
       * STEP 2: Calculate response time in hours
       */
      {
        $addFields: {
          timeTakenHours: {
            $divide: [
              {
                $subtract: ['$closedAt', '$createdAt'],
              },
              1000 * 60 * 60,
            ],
          },
        },
      },

      /**
       * STEP 3: Group by source
       */
      {
        $group: {
          _id: {
            $toLower: '$source',
          },
          avgTime: {
            $avg: '$timeTakenHours',
          },
          totalTickets: {
            $sum: 1,
          },
        },
      },

      /**
       * STEP 4: Project clean output
       */
      {
        $project: {
          _id: 0,
          source: '$_id',
          avgTime: {
            $round: ['$avgTime', 1],
          },
          totalTickets: 1,
        },
      },
    ];

    const result = (await this.QuestionCollection.aggregate(pipeline, {
      session,
    }).toArray()) as {
      source: string;
      avgTime: number;
      totalTickets: number;
    }[];

    const whatsapp = result.find(r => r.source === 'whatsapp')?.avgTime ?? 0;

    const ajrasakha = result.find(r => r.source === 'ajrasakha')?.avgTime ?? 0;

    return {
      whatsapp,
      ajrasakha,
    };
  }

  async getMonthAnalytics(
    goldenDataSelectedYear: string,
    goldenDataSelectedMonth: string,
    customStartTime?: string,
    customEndTime?: string,
    isTrainingUser?: boolean,
    isAdmin?: boolean,
    session?: ClientSession,
  ): Promise<{
    weeksData: GoldenDatasetEntry[];
    totalEntriesByType: number;
    totalVerifiedByType: number;
    moderatorBreakdown?: { moderatorName: string; count: number, moderatorHours?: number, auditorHours?: number, gateKeeperHours?: number }[];
    questionSourceBreakdown?: { whatsapp: number; ajrasakha: number };
    questionsAnsweredWithin120Min?: { whatsapp: number; ajrasakha: number };
    averageResponseTime?: { whatsapp: number; ajrasakha: number };
    questionsAnsweredAfter120Min?: { whatsapp: number; ajrasakha: number };
    questionStateBreakdown?: QuestionStateBreakdownBySource;
    paeMetrics?: { assigned: number; submitted: number; closed: number };
  }> {
    await this.init();

    const monthNames = [
      'January',
      'February',
      'March',
      'April',
      'May',
      'June',
      'July',
      'August',
      'September',
      'October',
      'November',
      'December',
    ];

    const yearNum = Number(goldenDataSelectedYear);
    const monthNum = monthNames.indexOf(goldenDataSelectedMonth);
    if (monthNum === -1) throw new BadRequestError('Invalid month name');

    const startDate = new Date(yearNum, monthNum, 1);
    const endDate = new Date(yearNum, monthNum + 1, 1);

    // Build match condition with optional time filtering
    const matchCondition: any = {
      createdAt: { $gte: startDate, $lt: endDate },
      status: { $ne: 'pass' },
      ...(!isAdmin &&
        (isTrainingUser
          ? { isTrainingQuestion: true }
          : { isTrainingQuestion: { $ne: true } })),
    };

    const closedMatchCondition: any = {
      status: 'closed',
      closedAt: {
        $gte: startDate,
        $lt: endDate,
      },
      ...(!isAdmin &&
        (isTrainingUser
          ? { isTrainingQuestion: true }
          : { isTrainingQuestion: { $ne: true } })),
    };

    // Add time filtering if provided
    if (customStartTime && customEndTime) {
      const [startHour, startMinute] = customStartTime.split(':').map(Number);
      const [endHour, endMinute] = customEndTime.split(':').map(Number);

      matchCondition.$expr = {
        $and: [
          {
            $gte: [
              {
                $add: [
                  {
                    $multiply: [
                      { $hour: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
                      60,
                    ],
                  },
                  { $minute: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
                ],
              },
              startHour * 60 + startMinute,
            ],
          },
          {
            $lte: [
              {
                $add: [
                  {
                    $multiply: [
                      { $hour: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
                      60,
                    ],
                  },
                  { $minute: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
                ],
              },
              endHour * 60 + endMinute,
            ],
          },
        ],
      };

      closedMatchCondition.$expr = {
        $and: [
          {
            $gte: [
              {
                $add: [
                  {
                    $multiply: [
                      {
                        $hour: {
                          date: '$closedAt',
                          timezone: 'Asia/Kolkata',
                        },
                      },
                      60,
                    ],
                  },
                  {
                    $minute: {
                      date: '$closedAt',
                      timezone: 'Asia/Kolkata',
                    },
                  },
                ],
              },
              startHour * 60 + startMinute,
            ],
          },
          {
            $lte: [
              {
                $add: [
                  {
                    $multiply: [
                      {
                        $hour: {
                          date: '$closedAt',
                          timezone: 'Asia/Kolkata',
                        },
                      },
                      60,
                    ],
                  },
                  {
                    $minute: {
                      date: '$closedAt',
                      timezone: 'Asia/Kolkata',
                    },
                  },
                ],
              },
              endHour * 60 + endMinute,
            ],
          },
        ],
      };
    }

    const weeksDataRaw = await this.QuestionCollection.aggregate(
      [
        {
          $match: matchCondition,
        },
        {
          $addFields: {
            weekOfMonth: { $ceil: { $divide: [{ $dayOfMonth: '$createdAt' }, 7] } },
          },
        },
        {
          $group: {
            _id: { week: '$weekOfMonth' },
            totalEntries: { $sum: 1 },
            totalVerified: {
              $sum: { $cond: [{ $eq: ['$status', 'closed'] }, 1, 0] },
            },
          },
        },
        { $sort: { '_id.week': 1 } },
      ],
      { session },
    ).toArray();

    const formattedWeeks = ['Week 1', 'Week 2', 'Week 3', 'Week 4', 'Week 5'];

    const weeksData: GoldenDatasetEntry[] = formattedWeeks.map((w, i) => {
      const match = weeksDataRaw.find(x => x._id.week === i + 1);
      return {
        week: w,
        // entries: 0,
        // verified: match?.totalClosed ?? 0,
        entries: match?.totalEntries ?? 0,
        verified: match?.totalVerified ?? 0,
      };
    });

    const [closedStats] = await this.QuestionCollection.aggregate(
      [
        {
          $match: closedMatchCondition,
        },
        {
          $count: 'totalVerified',
        },
      ],
      { session },
    ).toArray();

    const totalEntriesByType = weeksDataRaw.reduce(
      (acc, curr) => acc + (curr.totalEntries || 0),
      0,
    );
    const totalVerifiedByType = closedStats?.totalVerified ?? 0;

    const { moderatorBreakdown } = await this.getTodayApproved(
      isTrainingUser,
      isAdmin,
      session,
      startDate,
      endDate,
    );
    const questionSourceBreakdown = await this.getQuestionSourceBreakdown(
      session,
      startDate,
      endDate,
      customStartTime,
      customEndTime,
    );
    const questionsAnsweredWithin120Min =
      await this.getQuestionsAnsweredWithin120Minutes(
        session,
        startDate,
        endDate,
        customStartTime,
        customEndTime,
      );
    const averageResponseTime = await this.getAverageResponseTime(
      session,
      startDate,
      endDate,
      customStartTime,
      customEndTime,
    );
    const questionsAnsweredAfter120Min =
      await this.getQuestionsAnsweredAfter120Minutes(
        session,
        startDate,
        endDate,
      );
    const questionStateBreakdown = await this.getQuestionStateBreakdown(
      session,
      startDate,
      endDate,
    );
    const paeMetrics = await this.getPAEMetrics(
      session,
      startDate,
      endDate,
      customStartTime,
      customEndTime,
      isTrainingUser,
      isAdmin
    );
    return {
      weeksData,
      totalEntriesByType,
      totalVerifiedByType,
      moderatorBreakdown,
      questionSourceBreakdown,
      questionsAnsweredWithin120Min,
      averageResponseTime,
      questionsAnsweredAfter120Min,
      questionStateBreakdown,
      paeMetrics,
    };
  }

  async getWeekAnalytics(
    goldenDataSelectedYear: string,
    goldenDataSelectedMonth: string,
    goldenDataSelectedWeek: string,
    customStartTime?: string,
    customEndTime?: string,
    isTrainingUser?: boolean,
    isAdmin?: boolean,
    session?: ClientSession,
  ): Promise<{
    dailyData: GoldenDatasetEntry[];
    totalEntriesByType: number;
    totalVerifiedByType: number;
    moderatorBreakdown?: { moderatorName: string; count: number, moderatorHours?: number, auditorHours?: number, gateKeeperHours?: number }[];
    questionSourceBreakdown?: { whatsapp: number; ajrasakha: number };
    questionsAnsweredWithin120Min?: { whatsapp: number; ajrasakha: number };
    averageResponseTime?: { whatsapp: number; ajrasakha: number };
    questionsAnsweredAfter120Min?: { whatsapp: number; ajrasakha: number };
    questionStateBreakdown?: QuestionStateBreakdownBySource;
    paeMetrics?: { assigned: number; submitted: number; closed: number };
  }> {
    await this.init();
    const monthNames = [
      'January',
      'February',
      'March',
      'April',
      'May',
      'June',
      'July',
      'August',
      'September',
      'October',
      'November',
      'December',
    ];

    const monthNum = monthNames.indexOf(goldenDataSelectedMonth);
    if (monthNum === -1) throw new BadRequestError('Invalid month name');

    const yearNum = Number(goldenDataSelectedYear);

    // Calculate start and end dates for the selected week
    const weekNum = Number(goldenDataSelectedWeek.replace('Week ', ''));
    const startDay = (weekNum - 1) * 7 + 1; // start day of the week
    const endDay = startDay + 6; // end day of the week

    const startDate = new Date(yearNum, monthNum, startDay);
    const endDate = new Date(yearNum, monthNum, endDay + 1); // +1 for exclusive range

    // Build match condition with optional time filtering
    const matchCondition: any = {
      createdAt: { $gte: startDate, $lt: endDate },
      status: { $ne: 'pass' },
      ...(!isAdmin &&
        (isTrainingUser
          ? { isTrainingQuestion: true }
          : { isTrainingQuestion: { $ne: true } })),
    };

    const closedMatchCondition: any = {
      status: 'closed',
      closedAt: {
        $gte: startDate,
        $lt: endDate,
      },
      ...(!isAdmin &&
        (isTrainingUser
          ? { isTrainingQuestion: true }
          : { isTrainingQuestion: { $ne: true } })),
    };

    // Add time filtering if provided
    if (customStartTime && customEndTime) {
      const [startHour, startMinute] = customStartTime.split(':').map(Number);
      const [endHour, endMinute] = customEndTime.split(':').map(Number);

      matchCondition.$expr = {
        $and: [
          {
            $gte: [
              {
                $add: [
                  {
                    $multiply: [
                      { $hour: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
                      60,
                    ],
                  },
                  { $minute: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
                ],
              },
              startHour * 60 + startMinute,
            ],
          },
          {
            $lte: [
              {
                $add: [
                  {
                    $multiply: [
                      { $hour: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
                      60,
                    ],
                  },
                  { $minute: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
                ],
              },
              endHour * 60 + endMinute,
            ],
          },
        ],
      };

      closedMatchCondition.$expr = {
        $and: [
          {
            $gte: [
              {
                $add: [
                  {
                    $multiply: [
                      {
                        $hour: {
                          date: '$closedAt',
                          timezone: 'Asia/Kolkata',
                        },
                      },
                      60,
                    ],
                  },
                  {
                    $minute: {
                      date: '$closedAt',
                      timezone: 'Asia/Kolkata',
                    },
                  },
                ],
              },
              startHour * 60 + startMinute,
            ],
          },
          {
            $lte: [
              {
                $add: [
                  {
                    $multiply: [
                      {
                        $hour: {
                          date: '$closedAt',
                          timezone: 'Asia/Kolkata',
                        },
                      },
                      60,
                    ],
                  },
                  {
                    $minute: {
                      date: '$closedAt',
                      timezone: 'Asia/Kolkata',
                    },
                  },
                ],
              },
              endHour * 60 + endMinute,
            ],
          },
        ],
      };
    }
    const dailyDataRaw = await this.QuestionCollection.aggregate(
      [
        {
          $match: matchCondition,
        },
        {
          $addFields: {
            dayOfWeek: { $dayOfWeek: '$createdAt' },
          },
        },
        {
          $group: {
            _id: { day: '$dayOfWeek' },
            totalEntries: { $sum: 1 },
            totalVerified: {
              $sum: { $cond: [{ $eq: ['$status', 'closed'] }, 1, 0] },
            },
          },
        },
        { $sort: { '_id.day': 1 } },
      ],
      { session },
    ).toArray();

    const daysMap = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

    const dailyData: GoldenDatasetEntry[] = Array.from({ length: 7 }, (_, i) => {
      // MongoDB: 1 = Sunday, so index = dayOfWeek - 1
      const match = dailyDataRaw.find(d => d._id.day === i + 1);
      return {
        day: daysMap[i],
        // entries: 0,
        // verified: match?.totalClosed ?? 0,
        entries: match?.totalEntries ?? 0,
        verified: match?.totalVerified ?? 0,
      };
    });

    const [closedStats] = await this.QuestionCollection.aggregate(
      [
        {
          $match: closedMatchCondition,
        },
        {
          $count: 'totalVerified',
        },
      ],
      { session },
    ).toArray();

    const totalEntriesByType = dailyDataRaw.reduce(
      (acc, curr) => acc + curr.totalEntries,
      0,
    );
    const totalVerifiedByType = closedStats?.totalVerified ?? 0;

    const { moderatorBreakdown } = await this.getTodayApproved(
      isTrainingUser,
      isAdmin,
      session,
      startDate,
      endDate,
    );
    const questionSourceBreakdown = await this.getQuestionSourceBreakdown(
      session,
      startDate,
      endDate,
      customStartTime,
      customEndTime,
    );
    const questionsAnsweredWithin120Min =
      await this.getQuestionsAnsweredWithin120Minutes(
        session,
        startDate,
        endDate,
        customStartTime,
        customEndTime,
      );
    const averageResponseTime = await this.getAverageResponseTime(
      session,
      startDate,
      endDate,
      customStartTime,
      customEndTime,
    );
    const questionsAnsweredAfter120Min =
      await this.getQuestionsAnsweredAfter120Minutes(
        session,
        startDate,
        endDate,
      );
    const questionStateBreakdown = await this.getQuestionStateBreakdown(
      session,
      startDate,
      endDate,
    );
    const paeMetrics = await this.getPAEMetrics(
      session,
      startDate,
      endDate,
      customStartTime,
      customEndTime,
      isTrainingUser,
      isAdmin
    );
    return {
      dailyData,
      totalEntriesByType,
      totalVerifiedByType,
      moderatorBreakdown,
      questionSourceBreakdown,
      questionsAnsweredWithin120Min,
      averageResponseTime,
      questionsAnsweredAfter120Min,
      questionStateBreakdown,
      paeMetrics,
    };
  }

  async getDailyAnalytics(
    goldenDataSelectedYear: string,
    goldenDataSelectedMonth: string,
    goldenDataSelectedWeek: string,
    goldenDataSelectedDay: string,
    customStartTime?: string,
    customEndTime?: string,
    isTrainingUser?: boolean,
    isAdmin?: boolean,
    session?: ClientSession,
  ): Promise<{
    dayHourlyData: Record<string, GoldenDatasetEntry[]>;
    totalEntriesByType: number;
    totalVerifiedByType: number;
    moderatorBreakdown?: { moderatorName: string; count: number, moderatorHours?: number, auditorHours?: number, gateKeeperHours?: number }[];
    questionSourceBreakdown?: { whatsapp: number; ajrasakha: number };
    questionsAnsweredWithin120Min?: { whatsapp: number; ajrasakha: number };
    averageResponseTime?: { whatsapp: number; ajrasakha: number };
    paeMetrics?: { assigned: number; submitted: number; closed: number };
    questionsAnsweredAfter120Min?: { whatsapp: number; ajrasakha: number };
    questionStateBreakdown?: QuestionStateBreakdownBySource;
  }> {
    await this.init();
    const monthNames = [
      'January',
      'February',
      'March',
      'April',
      'May',
      'June',
      'July',
      'August',
      'September',
      'October',
      'November',
      'December',
    ];

    const monthNum = monthNames.indexOf(goldenDataSelectedMonth);
    if (monthNum === -1) throw new BadRequestError('Invalid month name');

    const yearNum = Number(goldenDataSelectedYear);
    const weekNum = Number(goldenDataSelectedWeek.replace('Week ', ''));

    // Calculate start and end day for the week
    const startDay = (weekNum - 1) * 7 + 1;
    const endDay = startDay + 6;

    const startDate = new Date(yearNum, monthNum, startDay);
    const endDate = new Date(yearNum, monthNum, endDay + 1); // exclusive

    // Map day names to numbers (JS: 0=Sun, 1=Mon...)
    const dayMap: Record<string, number> = {
      Sun: 0,
      Mon: 1,
      Tue: 2,
      Wed: 3,
      Thu: 4,
      Fri: 5,
      Sat: 6,
    };

    const selectedDayNum = dayMap[goldenDataSelectedDay];
    if (selectedDayNum === undefined) throw new BadRequestError('Invalid day');

    // Build match condition with optional time filtering
    const matchCondition: any = {
      createdAt: { $gte: startDate, $lt: endDate },
      status: { $ne: 'pass' },
      ...(!isAdmin &&
        (isTrainingUser
          ? { isTrainingQuestion: true }
          : { isTrainingQuestion: { $ne: true } })),
    };

    const closedMatchCondition: any = {
      // status: 'closed',
      closedAt: {
        $gte: startDate,
        $lt: endDate,
      },
      ...(!isAdmin &&
        (isTrainingUser
          ? { isTrainingQuestion: true }
          : { isTrainingQuestion: { $ne: true } })),
    };

    // Add time filtering if provided
    if (customStartTime && customEndTime) {
      const [startHour, startMinute] = customStartTime.split(':').map(Number);
      const [endHour, endMinute] = customEndTime.split(':').map(Number);

      matchCondition.$expr = {
        $and: [
          {
            $gte: [
              {
                $add: [
                  {
                    $multiply: [
                      { $hour: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
                      60,
                    ],
                  },
                  { $minute: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
                ],
              },
              startHour * 60 + startMinute,
            ],
          },
          {
            $lte: [
              {
                $add: [
                  {
                    $multiply: [
                      { $hour: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
                      60,
                    ],
                  },
                  { $minute: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
                ],
              },
              endHour * 60 + endMinute,
            ],
          },
        ],
      };

      closedMatchCondition.$expr = {
        $and: [
          {
            $gte: [
              {
                $add: [
                  {
                    $multiply: [
                      {
                        $hour: {
                          date: '$closedAt',
                          timezone: 'Asia/Kolkata',
                        },
                      },
                      60,
                    ],
                  },
                  {
                    $minute: {
                      date: '$closedAt',
                      timezone: 'Asia/Kolkata',
                    },
                  },
                ],
              },
              startHour * 60 + startMinute,
            ],
          },
          {
            $lte: [
              {
                $add: [
                  {
                    $multiply: [
                      {
                        $hour: {
                          date: '$closedAt',
                          timezone: 'Asia/Kolkata',
                        },
                      },
                      60,
                    ],
                  },
                  {
                    $minute: {
                      date: '$closedAt',
                      timezone: 'Asia/Kolkata',
                    },
                  },
                ],
              },
              endHour * 60 + endMinute,
            ],
          },
        ],
      };
    }


    const answers = await this.QuestionCollection.aggregate(
      [
        {
          $match: matchCondition,
        },
        {
          $addFields: {
            hourOfDay: { $hour: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
            dayOfWeek: {
              $dayOfWeek: { date: '$createdAt', timezone: 'Asia/Kolkata' },
            },
          },
        },
        {
          $match: {
            dayOfWeek: selectedDayNum + 1,
          },
        },
        {
          $group: {
            _id: '$hourOfDay',
            totalEntries: { $sum: 1 },
            totalVerified: {
              $sum: { $cond: [{ $eq: ['$status', 'closed'] }, 1, 0] },
            },
          },
        },
        {
          $sort: { _id: 1 },
        },
      ],
      { session },
    ).toArray();

    // const answers = await this.QuestionCollection.aggregate(
    //   [
    //     {
    //       $match: {
    //         status: 'closed',
    //         closedAt: {$gte: startDate, $lt: endDate},
    //       },
    //     },
    //     {
    //       $addFields: {
    //         dayOfWeek: {$dayOfWeek: '$closedAt'}, // 1=Sun, 2=Mon...
    //         hourOfDay: {$hour: '$closedAt'},
    //       },
    //     },
    //     {
    //       $match: {
    //         dayOfWeek: selectedDayNum + 1, // MongoDB: 1=Sun
    //       },
    //     },
    //     {
    //       $group: {
    //         _id: '$hourOfDay',
    //         totalClosed: {$sum: 1},
    //       },
    //     },
    //     {$sort: {_id: 1}},
    //   ],
    //   {session},
    // ).toArray();

    // Initialize all 24 hours with 0 entries
    const hourlyData: GoldenDatasetEntry[] = Array.from(
      { length: 24 },
      (_, i) => {
        const match = answers.find(a => a._id === i);
        return {
          hour: i.toString().padStart(2, '0') + ':00',
          // entries: 0,
          // verified: match?.totalClosed ?? 0,

          entries: match?.totalEntries ?? 0,
          verified: match?.totalVerified ?? 0,
        };
      },
    );

    const [closedStats] = await this.QuestionCollection.aggregate(
      [
        {
          $match: closedMatchCondition,
        },
        {
          $addFields: {
            dayOfWeek: {
              $dayOfWeek: {
                date: '$closedAt',
                timezone: 'Asia/Kolkata',
              },
            },
          },
        },
        {
          $match: {
            dayOfWeek: selectedDayNum + 1,
          },
        },
        {
          $count: 'totalVerified',
        },
      ],
      { session },
    ).toArray();

    const totalEntriesByType = answers.reduce(
      (acc, curr) => acc + curr.totalEntries,
      0,
    );
    const totalVerifiedByType = closedStats?.totalVerified ?? 0;

    // Filter moderator breakdown for the specific day
    const dayStartDate = new Date(
      yearNum,
      monthNum,
      startDay +
      selectedDayNum -
      dayMap[
      Object.keys(dayMap).find(
        key => dayMap[key] === (startDay % 7 === 0 ? 0 : startDay % 7),
      )!
      ],
    );

    const startOfWeekDate = new Date(yearNum, monthNum, startDay);
    const startOfWeekDayNum = startOfWeekDate.getDay();

    const diff = selectedDayNum - startOfWeekDayNum;
    const targetDate = new Date(yearNum, monthNum, startDay + diff);

    const targetDayNum = selectedDayNum;

    let specificDayStart: Date | null = null;
    let current = new Date(startDate);

    while (current < endDate) {
      if (current.getDay() === targetDayNum) {
        specificDayStart = new Date(current);
        break;
      }
      current.setDate(current.getDate() + 1);
    }

    let moderatorBreakdown: { moderatorName: string; count: number, moderatorHours?: number, auditorHours?: number, gateKeeperHours?: number }[] = [];
    let questionSourceBreakdown: { whatsapp: number; ajrasakha: number } = {
      whatsapp: 0,
      ajrasakha: 0,
    };
    let questionsAnsweredWithin120Min: { whatsapp: number; ajrasakha: number } = {
      whatsapp: 0,
      ajrasakha: 0,
    };
    let averageResponseTime: { whatsapp: number; ajrasakha: number } = {
      whatsapp: 0,
      ajrasakha: 0,
    };
    let questionsAnsweredAfter120Min: { whatsapp: number; ajrasakha: number } = {
      whatsapp: 0,
      ajrasakha: 0,
    };
    let questionStateBreakdown: QuestionStateBreakdownBySource | undefined;

    if (specificDayStart) {
      const specificDayEnd = new Date(specificDayStart);
      specificDayEnd.setDate(specificDayEnd.getDate() + 1);
      const result = await this.getTodayApproved(
        isTrainingUser,
        isAdmin,
        session,
        specificDayStart,
        specificDayEnd,
      );
      moderatorBreakdown = result.moderatorBreakdown || [];
      questionSourceBreakdown = await this.getQuestionSourceBreakdown(
        session,
        specificDayStart,
        specificDayEnd,
        customStartTime,
        customEndTime,
      );
      questionsAnsweredWithin120Min =
        await this.getQuestionsAnsweredWithin120Minutes(
          session,
          specificDayStart,
          specificDayEnd,
          customStartTime,
          customEndTime,
        );
      averageResponseTime = await this.getAverageResponseTime(
        session,
        specificDayStart,
        specificDayEnd,
        customStartTime,
        customEndTime,
      );
      questionsAnsweredAfter120Min =
        await this.getQuestionsAnsweredAfter120Minutes(
          session,
          specificDayStart,
          specificDayEnd,
        );
      questionStateBreakdown = await this.getQuestionStateBreakdown(
        session,
        specificDayStart,
        specificDayEnd,
      );
    }

    const paeMetrics = await this.getPAEMetrics(
      session,
      startDate,
      endDate,
      customStartTime,
      customEndTime,
      isTrainingUser,
      isAdmin
    );

    return {
      dayHourlyData: { [goldenDataSelectedDay]: hourlyData },
      totalEntriesByType,
      totalVerifiedByType,
      moderatorBreakdown,
      questionSourceBreakdown,
      questionsAnsweredWithin120Min,
      averageResponseTime,
      paeMetrics,
      questionsAnsweredAfter120Min,
      questionStateBreakdown,
    };
  }

  async getCustomRangeAnalytics(
    customStartDateTime: string,
    customEndDateTime: string,
    isTrainingUser?: boolean,
    isAdmin?: boolean,
    session?: ClientSession,
  ): Promise<{
    customData: GoldenDatasetEntry[];
    totalEntriesByType: number;
    totalVerifiedByType: number;
    moderatorBreakdown?: { moderatorName: string; count: number, moderatorHours?: number, auditorHours?: number, gateKeeperHours?: number }[];
    questionSourceBreakdown?: { whatsapp: number; ajrasakha: number };
    questionsAnsweredWithin120Min?: { whatsapp: number; ajrasakha: number };
    averageResponseTime?: { whatsapp: number; ajrasakha: number };
  }> {
    await this.init();

    const startDate = new Date(customStartDateTime);
    const endDate = new Date(customEndDateTime);

    if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
      throw new BadRequestError('Invalid date format');
    }

    if (startDate >= endDate) {
      throw new BadRequestError('Start date must be before end date');
    }

    // Aggregate data by day for the custom range
    const customDataRaw = await this.QuestionCollection.aggregate(
      [
        {
          $match: {
            createdAt: { $gte: startDate, $lt: endDate },
          },
        },
        {
          $group: {
            _id: {
              $dateToString: { format: '%Y-%m-%d', date: '$createdAt' },
            },
            totalEntries: { $sum: 1 },
            totalVerified: {
              $sum: { $cond: [{ $eq: ['$status', 'closed'] }, 1, 0] },
            },
          },
        },
        { $sort: { _id: 1 } },
      ],
      { session },
    ).toArray();

    const customData: GoldenDatasetEntry[] = customDataRaw.map((item: any) => ({
      month: item._id, // Using date string as label
      entries: item.totalEntries,
      verified: item.totalVerified,
    }));

    const totalEntriesByType = customData.reduce(
      (sum, d) => sum + d.entries,
      0,
    );
    const totalVerifiedByType = customData.reduce(
      (sum, d) => sum + d.verified,
      0,
    );

    const { moderatorBreakdown } = await this.getTodayApproved(
      isTrainingUser,
      isAdmin,
      session,
      startDate,
      endDate,
    );
    const questionSourceBreakdown = await this.getQuestionSourceBreakdown(
      session,
      startDate,
      endDate,
    );
    const questionsAnsweredWithin120Min =
      await this.getQuestionsAnsweredWithin120Minutes(
        session,
        startDate,
        endDate,
      );
    const averageResponseTime = await this.getAverageResponseTime(
      session,
      startDate,
      endDate,
    );

    return {
      customData,
      totalEntriesByType,
      totalVerifiedByType,
      moderatorBreakdown,
      questionSourceBreakdown,
      questionsAnsweredWithin120Min,
      averageResponseTime,
    };
  }

  async getCountBySource(
    timeRange: string, // 90d, 30d, 7d ,...
    isTrainingUser?: boolean,
    isAdmin?: boolean,
    session?: ClientSession,
  ): Promise<DashboardResponse['questionContributionTrend']> {
    await this.init();

    const rangeMatch = timeRange.match(/^(\d+)d$/);
    if (!rangeMatch) throw new Error('Invalid time range format');
    const days = Number(rangeMatch[1]);

    const startDate = new Date();
    startDate.setDate(startDate.getDate() - days);

    const results = await this.QuestionCollection.aggregate(
      [
        {
          $match: {
            createdAt: { $gte: startDate },
            ...(!isAdmin &&
              (isTrainingUser
                ? { isTrainingQuestion: true }
                : { isTrainingQuestion: { $ne: true } })),
          },
        },
        {
          $group: {
            _id: {
              source: '$source',
              day: {
                $dateToString: { format: '%Y-%m-%d', date: '$createdAt' },
              },
            },
            count: { $sum: 1 },
          },
        },
        {
          $group: {
            _id: '$_id.day',
            counts: {
              $push: {
                source: '$_id.source',
                count: '$count',
              },
            },
          },
        },
        {
          $sort: {
            _id: 1, // sort by date asc
          },
        },
      ],
      { session },
    ).toArray();

    const chartData = results.map(r => {
      const dataObj = {
        date: r._id,
        Ajrasakha: 0,
        Moderator: 0,
      };

      r.counts.forEach((item: any) => {
        if (item.source === 'AJRASAKHA') dataObj.Ajrasakha = item.count;
        if (item.source === 'AGRI_EXPERT') dataObj.Moderator = item.count;
      });

      return dataObj;
    });

    return chartData;
  }

  async getQuestionOverviewByStatus(
    isTrainingUser?: boolean,
    isAdmin?: boolean,
    session?: ClientSession,
  ): Promise<QuestionStatusOverview[]> {
    await this.init();

    const results = await this.QuestionCollection.aggregate(
      [
        {
          $match: {
            status: { $ne: 'pass' },
            ...(!isAdmin &&
              (isTrainingUser
                ? { isTrainingQuestion: true }
                : { isTrainingQuestion: { $ne: true } })),
          }
        },
        {
          $group: {
            _id: '$status',
            count: { $sum: 1 },
          },
        },
        {
          $project: {
            _id: 0,
            status: '$_id',
            value: '$count',
          },
        },
      ],
      { session },
    ).toArray();

    const allStatuses = ['open', 'delayed', 'in-review'];
    const overview: QuestionStatusOverview[] = allStatuses.map(status => {
      const found = results.find(r => r.status === status);
      return {
        status,
        value: found?.value ?? 0,
      };
    });

    return overview;
  }

  async getQuestionAnalytics(
    startTime?: string,
    endTime?: string,
    session?: ClientSession,
    status?: string[],
    state?: string[],
    source?: string[],
    crop?: string[],
    isTrainingUser?: boolean,
    isAdmin?: boolean,
  ): Promise<{ analytics: Analytics }> {
    await this.init();

    const filterDate: any = {};
    if (startTime) filterDate.$gte = new Date(`${startTime}T00:00:00.000Z`);
    if (endTime) filterDate.$lte = new Date(`${endTime}T23:59:59.999Z`);

    const matchStage: any = {
      ...(!isAdmin &&
        (isTrainingUser
          ? { isTrainingQuestion: true }
          : { isTrainingQuestion: { $ne: true } })),
    };
    if (status?.length) {
      matchStage.status = { $in: status };
    }
    if (Object.keys(filterDate).length > 0) {
      matchStage.createdAt = filterDate;
    }
    if (state?.length) {
      matchStage['details.state'] = { $in: state };
    }
    if (source?.length) {
      matchStage.source = { $in: source };
    }
    if (crop?.length) {
      const escapeRegex = (s: string) =>
        s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // matchStage['details.crop'] = {
      //   $in: crop.map((c) => new RegExp(`^${escapeRegex(c)}$`, 'i')),
      // };
      matchStage.$expr = {
        $in: [
          {
            $ifNull: ['$details.normalised_crop', '$details.crop'],
          },
          crop,
        ],
      };
    }

    const sortAllItems = (data: { name: string; count: number }[]) => {
      return [...data].sort((a, b) => b.count - a.count);
    };

    // Aggregate crop data
    const cropDataRaw = (await this.QuestionCollection.aggregate(
      [
        { $match: matchStage },
        // { $group: { _id: '$details.crop', count: { $sum: 1 } } },
        {
          $group: {
            _id: {
              $ifNull: [
                '$details.normalised_crop',
                {
                  $ifNull: ['$details.crop', 'Not Normalized'],
                },
              ],
            },
            count: { $sum: 1 },
          },
        },
        { $project: { name: '$_id', count: 1, _id: 0 } },
      ],
      { session },
    ).toArray()) as AnalyticsItem[];

    // Aggregate state data
    const stateDataRaw = (await this.QuestionCollection.aggregate(
      [
        { $match: matchStage },
        { $group: { _id: '$details.state', count: { $sum: 1 } } },
        { $project: { name: '$_id', count: 1, _id: 0 } },
      ],
      { session },
    ).toArray()) as AnalyticsItem[];

    // Aggregate domain data
    const domainDataRaw = (await this.QuestionCollection.aggregate(
      [
        { $match: matchStage },
        { $unwind: '$details.domain' },
        { $group: { _id: '$details.domain', count: { $sum: 1 } } },
        { $project: { name: '$_id', count: 1, _id: 0 } },
      ],
      { session },
    ).toArray()) as AnalyticsItem[];

    // Table: group by state × crop × source, pivot status counts
    const tableData = (await this.QuestionCollection.aggregate(
      [
        { $match: matchStage },
        {
          $group: {
            _id: {
              state: '$details.state',
              //  crop: '$details.crop',
              crop: {
                $ifNull: [
                  '$details.normalised_crop',
                  {
                    $ifNull: ['$details.crop', 'Not Normalized'],
                  },
                ],
              },
              source: '$source',
            },
            open: { $sum: { $cond: [{ $eq: ['$status', 'open'] }, 1, 0] } },
            closed: { $sum: { $cond: [{ $eq: ['$status', 'closed'] }, 1, 0] } },
            inReview: { $sum: { $cond: [{ $eq: ['$status', 'in-review'] }, 1, 0] } },
            delayed: { $sum: { $cond: [{ $eq: ['$status', 'delayed'] }, 1, 0] } },
            reRouted: { $sum: { $cond: [{ $eq: ['$status', 're-routed'] }, 1, 0] } },
            hold: { $sum: { $cond: [{ $eq: ['$status', 'hold'] }, 1, 0] } },
            paeSubmitted: {
              $sum: { $cond: [{ $eq: ['$status', 'pae_submitted'] }, 1, 0] },
            },
            draft: { $sum: { $cond: [{ $eq: ['$status', 'draft'] }, 1, 0] } },
            duplicate: { $sum: { $cond: [{ $eq: ['$status', 'duplicate'] }, 1, 0] } },
            total: { $sum: 1 },
            // Earliest question ever created in this group
            lastPushedDate: { $min: '$createdAt' },
            // Most recent closedAt among questions that are actually closed
            lastClosedDate: {
              $max: {
                $cond: [{ $eq: ['$status', 'closed'] }, '$closedAt', null],
              },
            },
          },
        },
        {
          $project: {
            _id: 0,
            state: '$_id.state',
            crop: '$_id.crop',
            source: '$_id.source',
            open: 1,
            closed: 1,
            inReview: 1,
            delayed: 1,
            reRouted: 1,
            hold: 1,
            paeSubmitted: 1,
            draft: 1,
            duplicate: 1,
            total: 1,
            lastPushedDate: 1,
            lastClosedDate: 1,
            completionPct: {
              $cond: [
                { $gt: ['$total', 0] },
                {
                  $round: [
                    { $multiply: [{ $divide: ['$closed', '$total'] }, 100] },
                    1,
                  ],
                },
                0,
              ],
            },
          },
        },
        { $sort: { state: 1, crop: 1, source: 1 } },
      ],
      { session },
    ).toArray()) as AnalyticsTableRow[];

    return {
      analytics: {
        cropData: sortAllItems(cropDataRaw),
        stateData: stateDataRaw,
        domainData: sortAllItems(domainDataRaw),
        tableData,
      },
    };
  }

  async getModeratorApprovalRate(
    currentUserId: string,
    session?: ClientSession,
    isTrainingUser?: boolean,
    isAdmin?: boolean
  ): Promise<ModeratorApprovalRate> {
    try {
      await this.init();

      let pendingTraining = 0;
      let pendingOther = 0;
      let approvedTraining = 0;
      let approvedOther = 0;

      if (isAdmin) {
        [pendingTraining, pendingOther, approvedTraining, approvedOther] =
          await Promise.all([
            this.QuestionCollection.countDocuments(
              { status: 'in-review', isTrainingQuestion: true },
              { session },
            ),
            this.QuestionCollection.countDocuments(
              { status: 'in-review', isTrainingQuestion: { $ne: true } },
              { session },
            ),
            this.QuestionCollection.countDocuments(
              { status: 'closed', isTrainingQuestion: true },
              { session },
            ),
            this.QuestionCollection.countDocuments(
              { status: 'closed', isTrainingQuestion: { $ne: true } },
              { session },
            ),
          ]);
      } else if (isTrainingUser) {
        [pendingTraining, approvedTraining] = await Promise.all([
          this.QuestionCollection.countDocuments(
            { status: 'in-review', isTrainingQuestion: true },
            { session },
          ),
          this.QuestionCollection.countDocuments(
            { status: 'closed', isTrainingQuestion: true },
            { session },
          ),
        ]);
      } else {
        [pendingOther, approvedOther] = await Promise.all([
          this.QuestionCollection.countDocuments(
            { status: 'in-review', isTrainingQuestion: { $ne: true } },
            { session },
          ),
          this.QuestionCollection.countDocuments(
            { status: 'closed', isTrainingQuestion: { $ne: true } },
            { session },
          ),
        ]);
      }

      const pending = pendingTraining + pendingOther;
      const approved = approvedTraining + approvedOther;
      const totalReviews = pending + approved || 0;

      const approvalRate =
        totalReviews > 0
          ? Number(((approved / totalReviews) * 100).toFixed(2))
          : 0;

      return {
        approved,
        pending,
        pendingTraining,
        pendingOther,
        approvedTraining,
        approvedOther,
        approvalRate,
      };
    } catch (error) {
      console.error('Error fetching moderator approval rate:', error);
      throw new InternalServerError('Failed to fetch moderator approval rate');
    }
  }
  async getAll(session?: ClientSession): Promise<IQuestion[]> {
    await this.init();
    return await this.QuestionCollection.find({}, { session })
      .sort({ createdAt: -1 })
      .toArray();
  }

  async getByStatus(
    status: IQuestion['status'],
    session?: ClientSession,
  ): Promise<IQuestion[]> {
    await this.init();
    return await this.QuestionCollection.find({ status }, { session })
      .sort({ createdAt: -1 })
      .toArray();
  }

  async bulkDeleteByIds(
    questionIds: string[],
    session?: ClientSession,
  ): Promise<{ deletedCount: number }> {
    await this.init();

    const objectIds = questionIds.map(id => new ObjectId(id));
    const result = await this.QuestionCollection.deleteMany(
      { _id: { $in: objectIds } },
      { session },
    );

    return {
      deletedCount: result.deletedCount ?? 0,
    };
  }

  async getQuestionsAndReviewLevel(
    query: GetDetailedQuestionsQuery & { searchEmbedding: number[] | null },
    session?: ClientSession,
  ): Promise<QuestionLevelResponse> {
    await this.init();
    const { page = 1, limit = 10, search, sort = '' } = query;
    const skip = (page - 1) * limit;

    const { filter } = await buildQuestionFilter(
      query,
      this.QuestionSubmissionCollection,
      this.AnswersCollection,
    );
    if (search && search.trim().length) {
      filter.question = { $regex: search.trim(), $options: 'i' };
    }

    //implement sort by level
    const levelMap: any = {
      level_0: 0,
      level_1: 1,
      level_2: 2,
      level_3: 3,
      level_4: 4,
      level_5: 5,
      level_6: 6,
      level_7: 7,
      level_8: 8,
      level_9: 9,
      level_10: 10,
    };

    const [levelKey, order] = sort.split('___');
    const levelIndex = levelMap[levelKey];
    const hasLevelSort =
      sort && sort.includes('___') && levelIndex !== undefined;
    const isTotalTurnAroundTimeSort =
      sort && sort.startsWith('totalTurnAround___');

    const sortDir = order === 'asc' ? 1 : -1;

    const dataPipeLine: any[] = [
      {
        $project: {
          _id: 1,
          question: 1,
          status: 1,
          createdAt: 1,
          updatedAt: 1,
          moderatorAssignedAt: 1,
          authors_history: 1, // ← Add authors_history to projection
        },
      },

      {
        $lookup: {
          from: 'question_submissions',
          localField: '_id',
          foreignField: 'questionId',
          as: 'submission',
        },
      },

      { $unwind: { path: '$submission', preserveNullAndEmptyArrays: true } },

      //normalize date
      {
        $addFields: {
          submissionCreatedAt: {
            $cond: [
              { $eq: [{ $type: '$submission.createdAt' }, 'string'] },
              { $toDate: '$submission.createdAt' },
              '$submission.createdAt',
            ],
          },

          history: {
            $map: {
              input: { $ifNull: ['$submission.history', []] },
              as: 'h',
              in: {
                $mergeObjects: [
                  '$$h',
                  {
                    createdAt: {
                      $cond: [
                        { $eq: [{ $type: '$$h.createdAt' }, 'string'] },
                        { $toDate: '$$h.createdAt' },
                        '$$h.createdAt',
                      ],
                    },
                    updatedAt: {
                      $cond: [
                        { $eq: [{ $type: '$$h.updatedAt' }, 'string'] },
                        { $toDate: '$$h.updatedAt' },
                        '$$h.updatedAt',
                      ],
                    },
                  },
                ],
              },
            },
          },
        },
      },
      {
        $addFields: {
          currentLevel: {
            $cond: [
              { $gt: [{ $size: '$history' }, 0] },
              { $subtract: [{ $size: '$history' }, 1] },
              -1,
            ],
          },

          // Author timer start time logic (same as getTimerStartTime)
          authorTimerStartTime: {
            $let: {
              vars: {
                isAuthor: {
                  $and: [
                    { $gt: [{ $size: { $ifNull: ['$submission.queue', []] } }, 0] },
                    { $eq: [{ $size: '$history' }, 0] },
                  ],
                },
                lastAuthorEntry: {
                  $cond: [
                    { $gt: [{ $size: { $ifNull: ['$authors_history', []] } }, 0] },
                    {
                      $arrayElemAt: [
                        { $ifNull: ['$authors_history', []] },
                        {
                          $subtract: [
                            { $size: { $ifNull: ['$authors_history', []] } },
                            1,
                          ],
                        },
                      ],
                    },
                    null,
                  ],
                },
              },
              in: {
                $cond: [
                  '$$isAuthor',
                  {
                    $cond: [
                      {
                        $and: [
                          {
                            $gt: [
                              { $size: { $ifNull: ['$authors_history', []] } },
                              0,
                            ],
                          },
                          { $ne: ['$$lastAuthorEntry', null] },
                        ],
                      },
                      '$$lastAuthorEntry.createdAt',
                      {
                        $cond: [
                          { $ne: ['$submissionCreatedAt', null] },
                          '$submissionCreatedAt',
                          '$createdAt',
                        ],
                      },
                    ],
                  },
                  {
                    $cond: [
                      { $gt: [{ $size: '$history' }, 0] },
                      {
                        $let: {
                          vars: {
                            lastHistoryEntry: {
                              $arrayElemAt: [
                                '$history',
                                { $subtract: [{ $size: '$history' }, 1] },
                              ],
                            },
                          },
                          in: '$$lastHistoryEntry.createdAt',
                        },
                      },
                      '$createdAt',
                    ],
                  },
                ],
              },
            },
          },
        },
      },

      {
        $addFields: {
          reviewLevels: {
            $map: {
              input: { $range: [0, 11] },
              as: 'idx',

              in: {
                $let: {
                  vars: {
                    hist: { $arrayElemAt: ['$history', '$$idx'] },
                    nextHist: {
                      $arrayElemAt: ['$history', { $add: ['$$idx', 1] }],
                    },

                    isAuthorNoHistory: {
                      $and: [
                        { $eq: ['$$idx', 0] },
                        { $eq: ['$currentLevel', -1] },
                        { $ne: ['$submissionCreatedAt', null] },
                      ],
                    },
                  },

                  in: {
                    $let: {
                      vars: {
                        // pending only applies to last level
                        isPending: {
                          $and: [
                            { $eq: ['$$idx', '$currentLevel'] },
                            { $ne: ['$$hist', null] },
                            {
                              $or: [
                                { $eq: ['$$hist.updatedAt', null] },
                                {
                                  $eq: ['$$hist.updatedAt', '$$hist.createdAt'],
                                },
                              ],
                            },
                          ],
                        },

                        secs: {
                          $cond: [
                            // submission exists + no history
                            '$$isAuthorNoHistory',

                            {
                              $let: {
                                vars: {
                                  rawDiff: {
                                    $dateDiff: {
                                      startDate: '$authorTimerStartTime',
                                      endDate: '$$NOW',
                                      unit: 'second',
                                    },
                                  },
                                },
                                in: { $max: [0, '$$rawDiff'] },
                              },
                            },

                            // normal
                            {
                              $cond: [
                                { $eq: ['$$idx', 0] },

                                {
                                  $cond: [
                                    {
                                      $and: [
                                        { $ne: ['$$hist', null] },
                                        {
                                          $ne: ['$authorTimerStartTime', null],
                                        },
                                      ],
                                    },
                                    {
                                      $let: {
                                        vars: {
                                          rawDiff: {
                                            $dateDiff: {
                                              startDate:
                                                '$authorTimerStartTime',
                                              endDate: '$$hist.createdAt',
                                              unit: 'second',
                                            },
                                          },
                                        },
                                        in: { $max: [0, '$$rawDiff'] },
                                      },
                                    },
                                    null,
                                  ],
                                },

                                // ===== NON-AUTHOR =====
                                {
                                  $cond: [
                                    { $lt: ['$$idx', '$currentLevel'] },

                                    // non-last
                                    {
                                      $cond: [
                                        {
                                          $and: [
                                            { $ne: ['$$hist', null] },
                                            { $ne: ['$$nextHist', null] },
                                          ],
                                        },
                                        {
                                          $dateDiff: {
                                            startDate: '$$hist.createdAt',
                                            endDate: '$$nextHist.createdAt',
                                            unit: 'second',
                                          },
                                        },
                                        null,
                                      ],
                                    },

                                    // last level
                                    {
                                      $cond: [
                                        {
                                          $and: [
                                            { $ne: ['$$hist', null] },
                                            {
                                              $or: [
                                                {
                                                  $eq: [
                                                    '$$hist.updatedAt',
                                                    null,
                                                  ],
                                                },
                                                {
                                                  $eq: [
                                                    '$$hist.updatedAt',
                                                    '$$hist.createdAt',
                                                  ],
                                                },
                                              ],
                                            },
                                          ],
                                        },

                                        // pending → now - createdAt
                                        {
                                          $dateDiff: {
                                            startDate: '$$hist.createdAt',
                                            endDate: '$$NOW',
                                            unit: 'second',
                                          },
                                        },

                                        // completed → updatedAt - createdAt
                                        {
                                          $cond: [
                                            { $ne: ['$$hist', null] },
                                            {
                                              $dateDiff: {
                                                startDate: '$$hist.createdAt',
                                                endDate: '$$hist.updatedAt',
                                                unit: 'second',
                                              },
                                            },
                                            null,
                                          ],
                                        },
                                      ],
                                    },
                                  ],
                                },
                              ],
                            },
                          ],
                        },
                      },

                      in: {
                        column: {
                          $cond: [
                            { $eq: ['$$idx', 0] },
                            'author',
                            { $concat: ['level ', { $toString: '$$idx' }] },
                          ],
                        },

                        value: {
                          $cond: [
                            {
                              $and: [
                                { $gt: ['$$idx', '$currentLevel'] },
                                { $not: '$$isAuthorNoHistory' },
                              ],
                            },
                            'NA',

                            {
                              $cond: [
                                { $eq: ['$$secs', null] },
                                'NA',

                                {
                                  $let: {
                                    vars: {
                                      h: {
                                        $floor: {
                                          $divide: ['$$secs', 3600],
                                        },
                                      },
                                      m: {
                                        $floor: {
                                          $mod: [{ $divide: ['$$secs', 60] }, 60],
                                        },
                                      },
                                      s: { $mod: ['$$secs', 60] },
                                    },

                                    in: {
                                      time: {
                                        $concat: [
                                          { $toString: '$$h' },
                                          ':',
                                          { $toString: '$$m' },
                                          ':',
                                          { $toString: '$$s' },
                                        ],
                                      },

                                      yet_to_complete: {
                                        $or: [
                                          '$$isPending',
                                          '$$isAuthorNoHistory',
                                        ],
                                      },
                                    },
                                  },
                                },
                              ],
                            },
                          ],
                        },
                        //time taken in seconds
                        sortSecs: '$$secs',
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    ];

    if (isTotalTurnAroundTimeSort) {
      dataPipeLine.push(
        {
          $addFields: {
            totalTurnAround: {
              $sum: {
                $filter: {
                  input: '$reviewLevels.sortSecs',
                  as: 's',
                  cond: { $ne: ['$$s', null] },
                },
              },
            },
          },
        },
        { $sort: { totalTurnAround: sortDir } },
      );
    } else if (hasLevelSort) {
      dataPipeLine.push(
        // Extract the requested level for sorting
        {
          $addFields: {
            sortValue: {
              $arrayElemAt: ['$reviewLevels.sortSecs', levelIndex],
            },
          },
        },
        { $sort: { sortValue: sortDir } },
      );
    } else {
      dataPipeLine.push({ $sort: { createdAt: -1 } });
    }
    dataPipeLine.push(
      { $skip: skip },
      { $limit: limit },

      {
        $project: {
          _id: 1,
          question: 1,
          status: 1,
          createdAt: 1,
          updatedAt: 1,
          reviewLevels: 1,
          totalTurnAround: 1,
          authors_history: 1,
          moderatorAssignedAt: 1,
          submission: {
            _id: '$submission._id',
            questionId: '$submission.questionId',
            createdAt: '$submission.createdAt',
            history: '$submission.history',
            queue: '$submission.queue',
          },
        },
      },
    );
    const pipeline: any[] = [
      { $match: filter },

      {
        $facet: {
          metadata: [{ $count: 'totalDocs' }],
          data: dataPipeLine,
        },
      },
    ];
    const result = await this.QuestionCollection.aggregate(pipeline, {
      session,
    }).toArray();

    const meta = result[0]?.metadata?.[0] ?? { totalDocs: 0 };
    const docs = result[0]?.data ?? [];

    const totalDocs = meta.totalDocs;
    const totalPages = Math.max(1, Math.ceil(totalDocs / limit));

    return {
      page,
      limit,
      totalDocs,
      totalPages,
      hasNextPage: page < totalPages,
      hasPrevPage: page > 1,

      data: docs.map(doc => ({
        _id: doc._id?.toString(),
        question: doc.question,
        status: doc.status,
        createdAt: doc.createdAt,
        updatedAt: doc.updatedAt ?? null,
        reviewLevels: doc.reviewLevels,
        authors_history: doc.authors_history,
        moderatorAssignedAt: doc.moderatorAssignedAt ?? null,
        submission: doc.submission,
      })),
    };
  }

  async findByDateRangeAndSource(
    startDate: Date,
    endDate: Date,
    sources: 'AJRASAKHA',
  ): Promise<IQuestion[]> {
    await this.init();
    const questions = await this.QuestionCollection.find(
      {
        source: sources,
        createdAt: {
          $gte: startDate,
          $lte: endDate,
        },
      },
      {
        projection: {
          userId: 0,
          contextId: 0,
        },
      },
    )
      .sort({ createdAt: -1 })
      .toArray();
    return questions.map(q => ({
      ...q,
      _id: q._id?.toString(),
    }));
  }
  async getMonthlyQuestionStats(
    startDate?: Date,
    endDate?: Date,
    isTrainingUser?: boolean,
    isAdmin?: boolean,
    session?: ClientSession,
  ): Promise<
    Array<{
      year: number;
      month: string;
      totalQuestions: number;
      modifiedAnswers: number;
      rejectedAnswers: number;
    }>
  > {
    await this.init();

    const monthNames = [
      'January',
      'February',
      'March',
      'April',
      'May',
      'June',
      'July',
      'August',
      'September',
      'October',
      'November',
      'December',
    ];

    // Set default dates if not provided
    const defaultStartDate = startDate || new Date('2025-09-01T00:00:00.000Z');
    let defaultEndDate = endDate || new Date();
    // Set end of day for endDate
    if (endDate) {
      defaultEndDate = new Date(endDate);
      defaultEndDate.setHours(23, 59, 59, 999);
    }

    // Get total questions per month
    const questionsPerMonth = await this.QuestionCollection.aggregate(
      [
        {
          $match: {
            createdAt: { $gte: defaultStartDate, $lte: defaultEndDate },
            ...(
              !isAdmin && isTrainingUser === true
                ? { isTrainingQuestion: true }
                : !isAdmin && isTrainingUser === false
                  ? { isTrainingQuestion: { $ne: true } }
                  : {}
            ),
          },
        },
        {
          $group: {
            _id: {
              year: { $year: '$createdAt' },
              month: { $month: '$createdAt' },
            },
            totalQuestions: { $sum: 1 },
          },
        },
        { $sort: { '_id.year': 1, '_id.month': 1 } },
      ],
      { session },
    ).toArray();

    const answerStats = await this.AnswersCollection.aggregate(
      [
        {
          $match: {
            createdAt: { $gte: defaultStartDate, $lte: defaultEndDate },
          },
        },

        {
          $lookup: {
            from: 'questions',
            localField: 'questionId',
            foreignField: '_id',
            as: 'question',
          },
        },

        {
          $unwind: '$question',
        },

        {
          $match: {
            ...(
              !isAdmin && isTrainingUser === true
                ? { isTrainingQuestion: true }
                : !isAdmin && isTrainingUser === false
                  ? { isTrainingQuestion: { $ne: true } }
                  : {}
            ),
          },
        },

        // Count modifications per answer
        {
          $addFields: {
            modificationsCount: { $size: { $ifNull: ['$modifications', []] } },
          },
        },

        // Group per question
        {
          $group: {
            _id: '$questionId',
            totalAnswers: { $sum: 1 },
            hasModifiedAnswer: {
              $max: { $cond: [{ $gte: ['$modificationsCount', 1] }, 1, 0] },
            },
            latestCreatedAt: { $max: '$createdAt' },
          },
        },

        // Month-wise metrics
        {
          $group: {
            _id: {
              year: { $year: '$latestCreatedAt' },
              month: { $month: '$latestCreatedAt' },
            },

            // Modified questions
            modifiedCount: {
              $sum: {
                $cond: [{ $eq: ['$hasModifiedAnswer', 1] }, 1, 0],
              },
            },

            // Rejected = multiple answers BUT no modifications
            rejectedCount: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $gte: ['$totalAnswers', 2] },
                      { $eq: ['$hasModifiedAnswer', 0] },
                    ],
                  },
                  1,
                  0,
                ],
              },
            },
          },
        },

        { $sort: { '_id.year': 1, '_id.month': 1 } },
      ],
      {
        allowDiskUse: true,
        session,
      },
    ).toArray();

    // Merge the results
    const results = questionsPerMonth.map((questionStat: any) => {
      const answerStat = answerStats.find(
        (a: any) =>
          a._id.year === questionStat._id.year &&
          a._id.month === questionStat._id.month,
      );

      return {
        year: questionStat._id.year,
        month: monthNames[questionStat._id.month - 1],
        totalQuestions: questionStat.totalQuestions,
        modifiedAnswers: answerStat?.modifiedCount || 0,
        rejectedAnswers: answerStat?.rejectedCount || 0,
      };
    });

    return results;
  }

  async getQuestionsByFilters(
    filters: any,
    session?: ClientSession,
    useDuplicateCollection = false,
    limit?: number,
  ): Promise<IQuestion[]> {
    await this.init();

    // for duplicate question
    //  useDuplicateCollection
    //   ? this.DuplicateQuestionCollection
    //   :
    const collection = this.QuestionCollection;

    let query = collection.find(filters, { session }).sort({ createdAt: -1 });

    if (limit) {
      query = query.limit(limit);
    }

    return await query.toArray();
  }

  /** Cursor over the questions matching `filters` (newest first). The driver pulls
   *  `batchSize` docs per round-trip, so callers can stream any number of rows
   *  without materialising the whole result set. Caller must close the cursor. */
  async streamQuestionsByFilters(
    filters: any,
    projection?: Document,
    batchSize = 500,
  ): Promise<FindCursor<IQuestion>> {
    await this.init();
    const cursor = this.QuestionCollection.find(filters, {
      ...(projection ? { projection } : {}),
      batchSize,
      allowDiskUse: true,
    }).sort({ createdAt: -1 });
    return cursor as unknown as FindCursor<IQuestion>;
  }

  async countQuestionsByFilters(filters: any): Promise<number> {
    await this.init();
    return this.QuestionCollection.countDocuments(filters);
  }

  /** Random sample of matching question ids (server-side $sample; only ids leave Mongo). */
  async sampleQuestionIdsByFilters(
    filters: any,
    size: number,
  ): Promise<ObjectId[]> {
    await this.init();
    if (size <= 0) return [];
    const docs = await this.QuestionCollection.aggregate<{ _id: ObjectId }>(
      [{ $match: filters }, { $sample: { size } }, { $project: { _id: 1 } }],
      { allowDiskUse: true },
    ).toArray();
    return docs.map(d => d._id);
  }

  /** Everything a streamed report must know before writing its header row, computed
   *  inside Mongo: matching count, the longest submission history (→ number of
   *  Author/Level columns) and whether any question has a closedAt. */
  async getFilteredReportShape(filters: any): Promise<{
    count: number;
    maxHistoryLength: number;
    hasClosedAt: boolean;
  }> {
    await this.init();
    const [shape] = await this.QuestionCollection.aggregate<{
      count: number;
      maxHistoryLength: number;
      hasClosedAt: number;
    }>(
      [
        { $match: filters },
        { $project: { _id: 1, closedAt: 1 } },
        {
          $lookup: {
            from: 'question_submissions',
            let: { qid: '$_id' },
            pipeline: [
              { $match: { $expr: { $eq: ['$questionId', '$$qid'] } } },
              {
                $project: {
                  _id: 0,
                  n: { $size: { $ifNull: ['$history', []] } },
                },
              },
            ],
            as: 'sub',
          },
        },
        {
          $group: {
            _id: null,
            count: { $sum: 1 },
            maxHistoryLength: { $max: { $ifNull: [{ $max: '$sub.n' }, 0] } },
            hasClosedAt: {
              $max: { $cond: [{ $ifNull: ['$closedAt', false] }, 1, 0] },
            },
          },
        },
      ],
      { allowDiskUse: true },
    ).toArray();

    return {
      count: shape?.count ?? 0,
      maxHistoryLength: shape?.maxHistoryLength ?? 0,
      hasClosedAt: (shape?.hasClosedAt ?? 0) === 1,
    };
  }

  async getAllQuestionEmbeddings(
    session?: ClientSession,
  ): Promise<{ _id: ObjectId; embedding: number[] }[]> {
    const results = await this.QuestionCollection.find(
      { embedding: { $exists: true, $ne: [] } },
      { projection: { _id: 1, embedding: 1 }, session },
    ).toArray();

    return results.map(doc => ({
      _id: typeof doc._id === 'string' ? new ObjectId(doc._id) : doc._id,
      embedding: doc.embedding || [],
    }));
  }
  async findTopSimilarQuestions(
    embedding: number[],
    k = 5,
    filter?: {
      state?: string;
      district?: string;
      crop?: string;
      domain?: string;
      season?: string;
    },
    session?: ClientSession,
  ): Promise<(ISimilarQuestion & { _vectorSearchScore: number })[]> {
    await this.init();

    const vectorSearchFilter: Record<string, string> = {};
    if (filter?.state) {
      vectorSearchFilter['details.state'] = filter.state;
    }
    if (filter?.district) {
      vectorSearchFilter['details.district'] = filter.district;
    }
    if (filter?.crop) {
      vectorSearchFilter['details.crop'] = filter.crop;
    }
    if (filter?.domain) {
      vectorSearchFilter['details.domain'] = filter.domain;
    }
    if (filter?.season) {
      vectorSearchFilter['details.season'] = filter.season;
    }

    const vectorSearchStage: any = {
      index: 'review_questions_vector_index', // your Atlas Vector Search index name
      path: 'embedding', // field storing the embeddings
      queryVector: embedding,
      numCandidates: k * 10, // recommended: 10x of k for better recall
      limit: k,
    };

    if (Object.keys(vectorSearchFilter).length > 0) {
      vectorSearchStage.filter = vectorSearchFilter;
    }

    const topSimilar = await this.QuestionCollection.aggregate(
      [
        {
          $vectorSearch: vectorSearchStage,
        },
        {
          $project: {
            _id: 1,
            question: 1,
            embedding: 1,
            details: 1,
            status: 1,
            // add other fields you need
            _vectorSearchScore: { $meta: 'vectorSearchScore' },
          },
        },
      ],
      { session },
    ).toArray();

    return topSimilar as any;
  }

  // Backfill normalised_crop (OPTIMIZED)
  async backfillNormalisedCrop(
    name: string,
    aliases: string[],
  ): Promise<number> {
    await this.init();

    const escapeRegex = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    const allValues = [name, ...(aliases || [])].map(v =>
      v.toLowerCase().trim(),
    );

    const conditions = allValues.map(val => ({
      'details.crop': { $regex: `^\\s*${escapeRegex(val)}\\s*$`, $options: 'i' },
    }));

    const result = await this.QuestionCollection.updateMany(
      {
        $and: [
          { $or: conditions },
          {
            $or: [
              { 'details.normalised_crop': { $exists: false } },
              { 'details.normalised_crop': null },
            ],
          },
        ],
      },
      {
        $set: {
          'details.normalised_crop': name.trim().toLowerCase(),
        },
      },
    );

    return result.modifiedCount;
  }

  async getQuestionsWithAnswerDetails(
    questionIds: string[],
  ): Promise<ICheckStatusResponse[]> {
    await this.init();
    const objectIds = questionIds.map(id => new ObjectId(id));

    const data = await this.QuestionCollection.aggregate([
      {
        $match: {
          _id: { $in: objectIds },
        },
      },

      // Lookup FINAL ANSWERS ONLY
      {
        $lookup: {
          from: 'answers',
          let: { qId: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ['$questionId', '$$qId'] },
                    { $eq: ['$isFinalAnswer', true] },
                  ],
                },
              },
            },

            // Join author
            {
              $lookup: {
                from: 'users',
                localField: 'authorId',
                foreignField: '_id',
                as: 'author',
              },
            },
            {
              $unwind: {
                path: '$author',
                preserveNullAndEmptyArrays: true,
              },
            },

            // Shape answer
            {
              $project: {
                _id: 0,
                answer: 1,

                sources: {
                  $map: {
                    input: { $ifNull: ['$sources', []] },
                    as: 's',
                    in: {
                      source: '$$s.source',
                      page: '$$s.page',
                      sourceType: '$$s.sourceType',
                      sourceName: '$$s.sourceName',
                    },
                  },
                },

                authorName: {
                  $trim: {
                    input: {
                      $concat: [
                        { $ifNull: ['$author.firstName', ''] },
                        ' ',
                        { $ifNull: ['$author.lastName', ''] },
                      ],
                    },
                  },
                },
              },
            },
          ],
          as: 'finalAnswer',
        },
      },

      // Flatten answer (take first if exists)
      {
        $addFields: {
          finalAnswer: { $arrayElemAt: ['$finalAnswer', 0] },
        },
      },

      // Final response shape
      {
        $project: {
          _id: 0,

          question_id: { $toString: '$_id' },

          status: {
            $cond: {
              if: { $ifNull: ['$finalAnswer', false] },
              then: 'closed',
              else: 'pending',
            },
          },

          // Question fields (include what you need)
          question: '$text',
          metadata: '$details',
          priority: 1,
          details: 1,
          createdAt: 1,

          // Answer fields
          answer: {
            $ifNull: ['$finalAnswer.answer', null],
          },

          sources: {
            $ifNull: ['$finalAnswer.sources', []],
          },

          author: {
            $ifNull: ['$finalAnswer.authorName', null],
          },
        },
      },
    ]).toArray();
    // 🔥 Create map for quick lookup
    const map = new Map(data.map(item => [item.question_id, item]));

    // 🔥 Final response based on input order
    return questionIds.map(id => {
      const found = map.get(id);

      if (!found) {
        return {
          question_id: id,
          status: 'not_found',
          answer: null,
          sources: [],
          author: null,
          metadata: null,
          message: 'Question not exist',
        };
      }

      return {
        question_id: found.question_id,
        status: found.status,
        answer: found.status === 'closed' ? found.answer : null,
        sources: found.status === 'closed' ? found.sources : [],
        author: found.status === 'closed' ? found.author : null,
        metadata: found.metadata ?? null,
      };
    });
  }

  async getQuestionStatusSummary(
    query: GetDetailedQuestionsQuery,
    body: DetailedQuestionsBodyDto,
    session?: ClientSession,
  ): Promise<{
    totalQuestions: number;
    statuses: { status: string; count: number }[];
    sourceCounts: { source: string; count: number }[];
  }> {
    await this.init();

    const { filter } = await buildQuestionFilter(
      { ...query, searchEmbedding: null },
      this.QuestionSubmissionCollection,
      this.AnswersCollection,
    );

    // Apply pae_review filter exactly matching findDetailedQuestions logic
    if (query.pae_review) {
      filter.pae_review = { $eq: true };
    } else {
      filter.pae_review = { $ne: true };
    }

    // Apply is_non_agri / dynamic filter exactly matching findDetailedQuestions logic
    if (query.is_non_agri === 'true' || query.is_non_agri === true) {
      // filter.status = 'non_agri';
    } else if (filter.status === undefined) {
      // filter.status = {$nin: ['non_agri', 'dynamic']};
    }

    const isDynamicTab =
      query.is_dynamic === 'true' ||
      query.is_dynamic === true ||
      (query.status && query.status.toLowerCase() === 'dynamic');

    if (isDynamicTab) {
      const isHoldFilter =
        query.isOnHold === 'true' ||
        (query.isOnHold as any) === true ||
        (query.status && query.status.toLowerCase() === 'hold');
      const isPassFilter =
        query.hiddenQuestions === 'true' ||
        (query.hiddenQuestions as any) === true ||
        (query.status && query.status.toLowerCase() === 'pass');

      if (isHoldFilter) {
        filter.isOnHold = { $eq: true };
        delete filter.status;
        if (!filter.$and) filter.$and = [];
        filter.$and.push({
          $or: [
            { tag: { $in: ['dynamic', 'static_dynamic'] } },
            { previousStatus: 'dynamic' },
          ],
        });
      } else if (isPassFilter) {
        filter.isHidden = { $eq: true };
        filter.status = 'pass';
        if (!filter.$and) filter.$and = [];
        filter.$and.push({
          tag: { $in: ['dynamic', 'static_dynamic'] },
        });
      } else if (query.status && query.status.toLowerCase() !== 'all' && query.status.toLowerCase() !== 'dynamic') {
        filter.tag = { $in: ['dynamic', 'static_dynamic'] };
      } else {
        filter.status = 'dynamic';
      }
    } else {
      // Apply isOnHold filter exactly matching findDetailedQuestions logic
      if (query.isOnHold === 'true') {
        filter.isOnHold = { $eq: true };
      }

      // Apply isHidden filter exactly matching findDetailedQuestions logic
      if (query.hiddenQuestions === 'true' || query.status === 'pass') {
        filter.isHidden = { $eq: true };
      }
    }

    // Apply states/normalisedCrops from body if provided (matching findDetailedQuestions logic)
    if (body?.states && body.states.length > 0) {
      filter['details.state'] = { $in: body.states };
    }
    if (body?.normalisedCrops && body.normalisedCrops.length > 0) {
      const hasNotSet = body.normalisedCrops.includes('__NOT_SET__');
      const realCrops = body.normalisedCrops.filter(c => c !== '__NOT_SET__');
      if (!hasNotSet) {
        filter['details.normalised_crop'] = { $in: realCrops };
      } else {
        const orConditions: any[] = [
          { 'details.normalised_crop': { $exists: false } },
          { 'details.normalised_crop': null },
          { 'details.normalised_crop': '' },
        ];
        if (realCrops.length > 0) {
          orConditions.push({ 'details.normalised_crop': { $in: realCrops } });
        }
        if (!filter.$and) filter.$and = [];
        filter.$and.push({ $or: orConditions });
      }
    }

    // Count overdue open questions as delayed, matching the list view (see utils/delayedQuestion.ts).
    const [statusResults, sourceResults] = await Promise.all([
      this.QuestionCollection.aggregate(
        [
          { $match: filter },
          { $addFields: { displayStatus: displayStatusExpr() } },
          { $group: { _id: '$displayStatus', count: { $sum: 1 } } },
          { $project: { _id: 0, status: '$_id', count: 1 } },
        ],
        { session },
      ).toArray(),
      // For static_dynamic status, group by tag instead of status
      query.status && query.status.toLowerCase() === 'static_dynamic'
        ? this.QuestionCollection.aggregate(
            [
              { $match: filter },
              { $group: { _id: '$tag', count: { $sum: 1 } } },
              { $project: { _id: 0, status: '$_id', count: 1 } },
            ],
            { session },
          ).toArray()
        : this.QuestionCollection.aggregate(
            [
              { $match: filter },
              { $group: { _id: '$source', count: { $sum: 1 } } },
              { $project: { _id: 0, source: '$_id', count: 1 } },
            ],
            { session },
          ).toArray(),
    ]);

    const statuses = statusResults.map(r => ({
      status: r.status as string,
      count: r.count as number,
    }));

    const sourceCounts = sourceResults.map(r => ({
      source: r.source as string,
      count: r.count as number,
    }));

    const totalQuestions = statuses.reduce((sum, s) => sum + s.count, 0);

    return { totalQuestions, statuses, sourceCounts };
  }

  async getPAEMetrics(
    session?: ClientSession,
    startDate?: Date,
    endDate?: Date,
    customStartTime?: string,
    customEndTime?: string,
    isTrainingUser?: boolean,
    isAdmin?: boolean,
  ): Promise<{
    assigned: number;
    submitted: number;
    closed: number;
  }> {
    await this.init();

    const matchCondition: any = {
      status: { $ne: 'pass' },
      ...(!isAdmin &&
        (isTrainingUser
          ? { isTrainingQuestion: true }
          : { isTrainingQuestion: { $ne: true } })),
    };
    const closedMatchCondition: any = {
      ...(!isAdmin &&
        (isTrainingUser
          ? { isTrainingQuestion: true }
          : { isTrainingQuestion: { $ne: true } })),
    };

    if (startDate && endDate) {
      // Filter by createdAt in IST format for assigned and submitted
      matchCondition.createdAt = {
        $gte: new Date(
          `${startDate.toISOString().split('T')[0]}T00:00:00.000+05:30`,
        ),
        $lt: new Date(
          `${endDate.toISOString().split('T')[0]}T23:59:59.999+05:30`,
        ),
      };

      // Filter by both createdAt and closedAt in IST format for closed
      closedMatchCondition.$and = [
        {
          createdAt: {
            $gte: new Date(
              `${startDate.toISOString().split('T')[0]}T00:00:00.000+05:30`,
            ),
            $lt: new Date(
              `${endDate.toISOString().split('T')[0]}T23:59:59.999+05:30`,
            ),
          },
        },
        {
          closedAt: {
            $gte: new Date(
              `${startDate.toISOString().split('T')[0]}T00:00:00.000+05:30`,
            ),
            $lt: new Date(
              `${endDate.toISOString().split('T')[0]}T23:59:59.999+05:30`,
            ),
          },
        },
      ];
    }

    // Add time filtering if provided
    if (customStartTime && customEndTime) {
      const [startHour, startMinute] = customStartTime.split(':').map(Number);
      const [endHour, endMinute] = customEndTime.split(':').map(Number);

      matchCondition.$expr = {
        $and: [
          {
            $gte: [
              {
                $add: [
                  {
                    $multiply: [
                      { $hour: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
                      60,
                    ],
                  },
                  { $minute: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
                ],
              },
              startHour * 60 + startMinute,
            ],
          },
          {
            $lte: [
              {
                $add: [
                  {
                    $multiply: [
                      { $hour: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
                      60,
                    ],
                  },
                  { $minute: { date: '$createdAt', timezone: 'Asia/Kolkata' } },
                ],
              },
              endHour * 60 + endMinute,
            ],
          },
        ],
      };
    }

    const paeMetrics = await this.QuestionCollection.aggregate(
      [
        {
          $facet: {
            assigned: [
              ...(Object.keys(matchCondition).length > 0
                ? [{ $match: matchCondition }]
                : []),
              {
                $match: {
                  pae_review: true,
                  $or: [{ status: 'open' }, { status: 'delayed' }],
                },
              },
              {
                $count: 'total',
              },
            ],
            submitted: [
              ...(Object.keys(matchCondition).length > 0
                ? [{ $match: matchCondition }]
                : []),
              {
                $match: {
                  status: 'pae_submitted',
                },
              },
              {
                $count: 'total',
              },
            ],
            closed: [
              ...(Object.keys(closedMatchCondition).length > 0
                ? [{ $match: closedMatchCondition }]
                : []),
              {
                $match: {
                  pae_review: true,
                  status: 'closed',
                },
              },
              {
                $count: 'total',
              },
            ],
          },
        },
      ],
      { session },
    ).toArray();

    const result = paeMetrics[0];

    return {
      assigned: result.assigned[0]?.total ?? 0,
      submitted: result.submitted[0]?.total ?? 0,
      closed: result.closed[0]?.total ?? 0,
    };
  }

  async count(filter = {}) {
    await this.init();
    return await this.QuestionCollection.countDocuments(filter);
  }

  async getQuestionsWithEmptyEmbeddings(
    limit = 50,
  ): Promise<{ _id: ObjectId; question: string; text?: string }[]> {
    await this.init();

    return this.QuestionCollection.find(
      {
        $or: [
          { embedding: { $exists: false } },
          { embedding: null },
          { embedding: { $size: 0 } },
        ],
      },
      { projection: { _id: 1, question: 1, text: 1 }, limit },
    ).toArray() as Promise<{ _id: ObjectId; question: string; text?: string }[]>;
  }

  async getQuestionsMissingEmbedding(
    limit = 50,
  ): Promise<
    { _id: ObjectId; question: string; text?: string; status?: string }[]
  > {
    await this.init();

    return this.QuestionCollection.find(
      {
        $or: [
          { embedding: { $exists: false } },
          { embedding: null },
          { embedding: { $size: 0 } },
        ],
      },
      {
        projection: { _id: 1, question: 1, text: 1, status: 1 },
        limit,
      },
    ).toArray() as Promise<
      { _id: ObjectId; question: string; text?: string; status?: string }[]
    >;
  }

  async updateQuestionEmbedding(
    questionId: string,
    embedding: number[],
  ): Promise<{ matchedCount: number; modifiedCount: number }> {
    await this.init();
    const res = await this.QuestionCollection.updateOne(
      { _id: new ObjectId(questionId) },
      { $set: { embedding, updatedAt: new Date() } },
    );
    return { matchedCount: res.matchedCount, modifiedCount: res.modifiedCount };
  }

  async bulkUpdateEmbeddings(
    updates: Array<{
      questionId: string;
      embedding: number[];
      normalisedCrop?: string;
    }>,
  ): Promise<{ modifiedCount: number }> {
    await this.init();
    if (!Array.isArray(updates) || updates.length === 0) {
      return { modifiedCount: 0 };
    }

    const bulkOps = updates.map(update => {
      const setObj: any = {
        updatedAt: new Date(),
      };

      // Always include embedding
      setObj.embedding = update.embedding;

      // Only add normalised_crop if provided
      if (update.normalisedCrop !== undefined) {
        setObj['details.normalised_crop'] = update.normalisedCrop;
      }

      return {
        updateOne: {
          filter: { _id: new ObjectId(update.questionId) },
          update: { $set: setObj },
        },
      };
    });

    const result = await this.QuestionCollection.bulkWrite(bulkOps);
    return { modifiedCount: result.modifiedCount };
  }

  async getShiftBasedMetrics(
    startDate: string,
    // endDate: string,
    shift: 'morning' | 'evening' | 'all',
    source: 'annam' | 'whatsapp' | 'agri_expert',
    from: string,
    to: string,
    isTrainingUser?: boolean,
    isAdmin?: boolean,
    session?: ClientSession,
  ): Promise<{
    openAtMidnight: number;
    closedBetween12And6: number;
    questionsAdded: number;
    questionsClosed: number;
    averageClosureTimeInMinutes: number;
    totalReroutedQuestions: number;
  }> {
    await this.init();

    const start = new Date(`${startDate}T00:00:00+05:30`);

    const end = new Date(`${startDate}T23:59:59.999+05:30`);

    const midnight = new Date(start);
    midnight.setDate(midnight.getDate() + 1);
    midnight.setHours(0, 0, 0, 0);

    const sixAM = new Date(start);
    sixAM.setDate(sixAM.getDate() + 1);
    sixAM.setHours(6, 0, 0, 0);

    const createdAtShiftFilter = getShiftFilter('createdAt', shift, from, to);

    const closedAtShiftFilter = getShiftFilter('closedAt', shift, from, to);

    const sourceFilter =
      source === 'annam'
        ? 'AJRASAKHA'
        : source === 'whatsapp'
          ? 'WHATSAPP'
          : 'AGRI_EXPERT';

    const trainingFilter = !isAdmin && isTrainingUser === true
      ? { isTrainingQuestion: true }
      : !isAdmin && isTrainingUser === false
        ? { isTrainingQuestion: { $ne: true } }
        : {}


    const [
      openAtMidnight,
      closedBetween12And6,
      questionsAdded,
      questionsClosed,
      averageClosureTimeResult,
      totalReroutedQuestions,
    ] = await Promise.all([

      // Questions that were not closed before 12:00 AM
      this.QuestionCollection.countDocuments(
        {
          createdAt: {
            $gte: start,
            $lte: end,
          },
          source: sourceFilter,
          ...trainingFilter,
          $or: [
            { closedAt: null },
            { closedAt: { $gte: midnight } },
          ],
        },
        { session },
      ),

      // Questions that were closed between 12:00 AM and 6:00 AM
      this.QuestionCollection.countDocuments(
        {
          createdAt: {
            $gte: start,
            $lte: end,
          },
          source: sourceFilter,
          ...trainingFilter,
          closedAt: {
            $gte: midnight,
            $lt: sixAM,
          },
        },
        { session },
      ),

      /**
       * Questions Added
       */
      this.QuestionCollection.countDocuments(
        {
          createdAt: {
            $gte: start,
            $lte: end,
          },

          source: sourceFilter,
          ...trainingFilter,

          ...createdAtShiftFilter,
        },
        { session },
      ),

      /**
       * Questions Closed
       */
      this.QuestionCollection.countDocuments(
        {
          status: 'closed',

          closedAt: {
            $gte: start,
            $lte: end,
          },

          source: sourceFilter,
          ...trainingFilter,

          ...closedAtShiftFilter,
        },
        { session },
      ),

      /**
       * Average Closure Time
       *
       * Only consider questions:
       * 1. Opened within selected date range
       * 2. Opened within selected shift
       * 3. Already closed
       */
      this.QuestionCollection.aggregate(
        [
          {
            $match: {
              status: 'closed',
              createdAt: {
                $gte: start,
                $lte: end,
              },
              closedAt: {
                $exists: true,
              },

              source: sourceFilter,
              ...trainingFilter,

              ...createdAtShiftFilter,
            },
          },

          {
            $project: {
              closureTimeInMinutes: {
                $divide: [
                  {
                    $subtract: ['$closedAt', '$createdAt'],
                  },
                  1000 * 60,
                ],
              },
            },
          },

          {
            $group: {
              _id: null,
              averageClosureTimeInMinutes: {
                $avg: '$closureTimeInMinutes',
              },
            },
          },
        ],
        { session },
      ).toArray(),

      /**
       * total rerouted questions
       *
       * Only consider questions:
       * 1. Opened within selected date range
       * 2. Opened within selected shift
       */
      this.QuestionCollection.aggregate(
        [
          {
            $match: {
              status: 're-routed',
              createdAt: {
                $gte: start,
                $lte: end,
              },

              source: sourceFilter,
              ...trainingFilter,

              ...createdAtShiftFilter,
            },
          },

          {
            $count: 'totalReroutedQuestions',
          },
        ],
        { session },
      ).toArray(),
    ]);

    return {
      openAtMidnight,
      closedBetween12And6,
      questionsAdded,
      questionsClosed,
      averageClosureTimeInMinutes: Number(
        (averageClosureTimeResult[0]?.averageClosureTimeInMinutes || 0).toFixed(
          2,
        ),
      ),
      totalReroutedQuestions:
        totalReroutedQuestions[0]?.totalReroutedQuestions || 0,
    };
  }

  async getShiftBasedTrends(
    startDate: string,
    // endDate: string,
    shift: 'morning' | 'evening' | 'all',
    source: 'annam' | 'whatsapp' | 'agri_expert',
    from: string,
    to: string,
    isTrainingUser?: boolean,
    isAdmin?: boolean,
    session?: ClientSession,
  ): Promise<
    {
      hour: string;
      added: number;
      closed: number;
    }[]
  > {
    await this.init();

    const start = new Date(`${startDate}T00:00:00+05:30`);

    const end = new Date(`${startDate}T23:59:59.999+05:30`);

    const sourceFilter =
      source === 'annam'
        ? 'AJRASAKHA'
        : source === 'whatsapp'
          ? 'WHATSAPP'
          : 'AGRI_EXPERT';

    const trainingFilter = !isAdmin && isTrainingUser === true
      ? { isTrainingQuestion: true }
      : !isAdmin && isTrainingUser === false
        ? { isTrainingQuestion: { $ne: true } }
        : {}

    /**
     * Added Questions Aggregation
     */
    const addedAnalytics = await this.QuestionCollection.aggregate(
      [
        {
          $match: {
            createdAt: {
              $gte: start,
              $lte: end,
            },
            source: sourceFilter,
            ...trainingFilter,
            ...getShiftFilter('createdAt', shift, from, to),
          },
        },

        {
          $group: {
            _id: {
              $dateToString: {
                format: '%H:00',
                date: '$createdAt',
                timezone: 'Asia/Kolkata',
              },
            },
            added: {
              $sum: 1,
            },
          },
        },

        {
          $sort: {
            _id: 1,
          },
        },
      ],
      { session },
    ).toArray();

    /**
     * Closed Questions Aggregation
     */
    const closedAnalytics = await this.QuestionCollection.aggregate(
      [
        {
          $match: {
            status: 'closed',
            closedAt: {
              $gte: start,
              $lte: end,
            },
            source: sourceFilter,
            ...trainingFilter,
            ...getShiftFilter('closedAt', shift, from, to),
          },
        },

        {
          $group: {
            _id: {
              $dateToString: {
                format: '%H:00',
                date: '$closedAt',
                timezone: 'Asia/Kolkata',
              },
            },
            closed: {
              $sum: 1,
            },
          },
        },

        {
          $sort: {
            _id: 1,
          },
        },
      ],
      { session },
    ).toArray();

    /**
     * Create fixed 24-hour buckets
     */
    const analyticsMap = new Map<
      string,
      {
        hour: string;
        added: number;
        closed: number;
      }
    >();

    /**
     * Initialize all hours
     */
    for (let hour = 0; hour < 24; hour++) {
      const formattedHour = `${hour.toString().padStart(2, '0')}:00`;

      analyticsMap.set(formattedHour, {
        hour: formattedHour,
        added: 0,
        closed: 0,
      });
    }

    /**
     * Merge added analytics
     */
    for (const item of addedAnalytics) {
      if (analyticsMap.has(item._id)) {
        analyticsMap.get(item._id)!.added = item.added;
      }
    }

    /**
     * Merge closed analytics
     */
    for (const item of closedAnalytics) {
      if (analyticsMap.has(item._id)) {
        analyticsMap.get(item._id)!.closed = item.closed;
      }
    }

    /**
     * Convert map to sorted array
     */
    const result = Array.from(analyticsMap.values()).sort((a, b) =>
      a.hour.localeCompare(b.hour),
    );

    return result;
  }

  async getQuestionStatusDistribution(
    startDate: string,
    // endDate: string,
    shift: 'morning' | 'evening' | 'all',
    source: 'annam' | 'whatsapp' | 'agri_expert',
    from: string,
    to: string,
    isTrainingUser?: boolean,
    isAdmin?: boolean,
    session?: ClientSession,
  ): Promise<
    {
      status: string;
      count: number;
    }[]
  > {
    await this.init();

    const start = new Date(`${startDate}T00:00:00+05:30`);

    const end = new Date(`${startDate}T23:59:59.999+05:30`);

    const sourceFilter =
      source === 'annam'
        ? 'AJRASAKHA'
        : source === 'whatsapp'
          ? 'WHATSAPP'
          : 'AGRI_EXPERT';

    const trainingFilter = !isAdmin && isTrainingUser === true
      ? { isTrainingQuestion: true }
      : !isAdmin && isTrainingUser === false
        ? { isTrainingQuestion: { $ne: true } }
        : {}

    const result = await this.QuestionCollection.aggregate(
      [
        /**
         * Match questions in date range
         */
        {
          $match: {
            createdAt: {
              $gte: start,
              $lte: end,
            },
            source: sourceFilter,
            ...trainingFilter,
            ...getShiftFilter('createdAt', shift, from, to),
          },
        },

        /**
         * Group by status
         */
        {
          $group: {
            _id: '$status',
            count: {
              $sum: 1,
            },
          },
        },

        /**
         * Sort descending
         */
        {
          $sort: {
            count: -1,
          },
        },
      ],
      { session },
    ).toArray();

    return result.map(item => ({
      status: item._id || 'unknown',
      count: item.count,
    }));
  }

  async getQuestionLevelDistribution(
    startDate: string,
    // endDate: string,
    shift: 'morning' | 'evening' | 'all',
    source: 'annam' | 'whatsapp' | 'agri_expert',
    from: string,
    to: string,
    isTrainingUser?: boolean,
    isAdmin?: boolean,
    session?: ClientSession,
  ): Promise<
    {
      level: string;
      count: number;
    }[]
  > {
    await this.init();

    const start = new Date(`${startDate}T00:00:00+05:30`);

    const end = new Date(`${startDate}T23:59:59.999+05:30`);

    const sourceFilter =
      source === 'annam'
        ? 'AJRASAKHA'
        : source === 'whatsapp'
          ? 'WHATSAPP'
          : 'AGRI_EXPERT';

    const trainingFilter = !isAdmin && isTrainingUser === true
      ? { isTrainingQuestion: true }
      : !isAdmin && isTrainingUser === false
        ? { isTrainingQuestion: { $ne: true } }
        : {}

    const result = await this.QuestionSubmissionCollection.aggregate(
      [
        /**
         * Filter submissions
         */
        {
          $match: {
            createdAt: {
              $gte: start,
              $lte: end,
            },
            ...getShiftFilter('createdAt', shift, from, to),
          },
        },

        /**
         * Join question and filter by source
         */
        {
          $lookup: {
            from: 'questions',
            localField: 'questionId',
            foreignField: '_id',
            as: 'question',
          },
        },

        {
          $unwind: '$question',
        },

        {
          $match: {
            'question.source': sourceFilter,
            ...trainingFilter
          },
        },

        /**
         * Compute lengths
         */
        {
          $addFields: {
            historyLength: {
              $size: '$history',
            },
            queueLength: {
              $size: '$queue',
            },
          },
        },

        /**
         * Remove unassigned
         */
        {
          $match: {
            $or: [
              {
                historyLength: {
                  $gt: 0,
                },
              },
              {
                queueLength: {
                  $gt: 0,
                },
              },
            ],
          },
        },

        /**
         * Compute level
         */
        {
          $addFields: {
            currentLevel: {
              $cond: [
                {
                  $eq: ['$historyLength', 0],
                },
                0,
                {
                  $subtract: ['$historyLength', 1],
                },
              ],
            },
          },
        },

        /**
         * Group by level
         */
        {
          $group: {
            _id: '$currentLevel',
            count: {
              $sum: 1,
            },
          },
        },

        /**
         * Sort ascending
         */
        {
          $sort: {
            _id: 1,
          },
        },
      ],
      { session },
    ).toArray();

    return result.map(item => ({
      level: `Level ${item._id}`,
      count: item.count,
    }));
  }

  async getShiftBasedTopExperts(
    startDate: string,
    // endDate: string,
    shift: 'morning' | 'evening' | 'all',
    source: 'annam' | 'whatsapp' | 'agri_expert',
    from: string,
    to: string,
    isTrainingUser?: boolean,
    isAdmin?: boolean,
    session?: ClientSession,
  ): Promise<
    {
      userId: string;
      name: string;
      reviewCount: number;
      reputation: number;
      incentive: number;
      penalty: number;
    }[]
  > {
    await this.init();

    const start = new Date(`${startDate}T00:00:00+05:30`);

    const end = new Date(`${startDate}T23:59:59.999+05:30`);

    const sourceFilter =
      source === 'annam'
        ? 'AJRASAKHA'
        : source === 'whatsapp'
          ? 'WHATSAPP'
          : 'AGRI_EXPERT';

    const trainingFilter = !isAdmin && isTrainingUser === true
      ? { isTrainingQuestion: true }
      : !isAdmin && isTrainingUser === false
        ? { isTrainingQuestion: { $ne: true } }
        : {}

    const result = await this.QuestionSubmissionCollection.aggregate<{
      userId: ObjectId;
      name: string;
      reviewCount: number;
      reputation: number;
      incentive: number;
      penalty: number;
    }>(
      [
        /**
        * Join question and filter by source
        */
        {
          $lookup: {
            from: 'questions', // replace if needed
            let: {
              questionId: '$questionId',
            },
            pipeline: [
              {
                $match: {
                  $expr: {
                    $eq: ['$_id', '$$questionId'],
                  },
                  source: sourceFilter,
                  ...trainingFilter,
                },
              },
            ],
            as: 'question',
          },
        },

        /**
        * Keep only matching questions
        */
        {
          $match: {
            question: {
              $ne: [],
            },
          },
        },
        /**
         * Expand history
         */
        {
          $unwind: '$history',
        },

        /**
         * Match reviewed entries
         */
        {
          $match: {
            'history.createdAt': {
              $gte: start,
              $lte: end,
            },
            ...getShiftFilter('history.createdAt', shift, from, to),
            /**
             * Either:
             * - answer exists
             * - reviewId exists
             */
            $or: [
              {
                'history.answer': {
                  $exists: true,
                },
              },
              {
                'history.reviewId': {
                  $exists: true,
                },
              },
            ],
          },
        },

        /**
         * Group by reviewer
         */
        {
          $group: {
            _id: '$history.updatedBy',
            reviewCount: {
              $sum: 1,
            },
          },
        },

        /**
         * Join users
         */
        {
          $lookup: {
            from: 'users',
            localField: '_id',
            foreignField: '_id',
            as: 'user',
          },
        },

        /**
         * Flatten user
         */
        {
          $unwind: '$user',
        },

        /**
         * Sort descending
         */
        {
          $sort: {
            reviewCount: -1,
          },
        },

        /**
         * Top 5 only
         */
        {
          $limit: 5,
        },

        /**
         * Final projection
         */
        {
          $project: {
            _id: 0,
            userId: '$user._id',
            name: {
              $concat: ['$user.firstName', ' ', '$user.lastName'],
            },
            reviewCount: 1,
            reputation: '$user.reputation_score',
            incentive: '$user.incentive',
            penalty: '$user.penalty',
          },
        },
      ],
      { session },
    ).toArray();

    return result.map(item => ({
      ...item,
      userId: item.userId.toString(),
    }));
  }

  async getShiftBasedTopApprovingExperts(
    startDate: string,
    // endDate: string,
    shift: 'morning' | 'evening' | 'all',
    source: 'annam' | 'whatsapp' | 'agri_expert',
    from: string,
    to: string,
    isTrainingUser?: boolean,
    isAdmin?: boolean,
    session?: ClientSession,
  ): Promise<
    {
      userId: string;
      name: string;
      approvedCount: number;
    }[]
  > {
    await this.init();

    const start = new Date(`${startDate}T00:00:00+05:30`);

    const end = new Date(`${startDate}T23:59:59.999+05:30`);

    const sourceFilter =
      source === 'annam'
        ? 'AJRASAKHA'
        : source === 'whatsapp'
          ? 'WHATSAPP'
          : 'AGRI_EXPERT';

    const trainingFilter = !isAdmin && isTrainingUser === true
      ? { isTrainingQuestion: true }
      : !isAdmin && isTrainingUser === false
        ? { isTrainingQuestion: { $ne: true } }
        : {}

    const result = await this.AnswersCollection.aggregate<{
      userId: ObjectId;
      name: string;
      approvedCount: number;
    }>(
      [
        {
          $match: {
            status: 'approved',
            updatedAt: {
              $gte: start,
              $lte: end,
            },
            ...getShiftFilter('updatedAt', shift, from, to),
          },
        },

        /**
         * Join question
         */
        {
          $lookup: {
            from: 'questions', // verify collection name
            let: {
              questionId: '$questionId',
            },
            pipeline: [
              {
                $match: {
                  $expr: {
                    $eq: ['$_id', '$$questionId'],
                  },
                  source: sourceFilter,
                  ...trainingFilter,
                },
              },
            ],
            as: 'question',
          },
        },

        /**
         * Keep only answers whose question matches source
         */
        {
          $match: {
            question: {
              $ne: [],
            },
          },
        },

        {
          $group: {
            _id: '$approvedBy',
            approvedCount: {
              $sum: 1,
            },
          },
        },

        /**
         * Join users
         */
        {
          $lookup: {
            from: 'users',
            localField: '_id',
            foreignField: '_id',
            as: 'user',
          },
        },

        /**
         * Flatten user
         */
        {
          $unwind: '$user',
        },

        /**
         * Highest approvals first
         */
        {
          $sort: {
            approvedCount: -1,
          },
        },

        /**
         * Top 5 only
         */
        {
          $limit: 5,
        },

        /**
         * Final projection
         */
        {
          $project: {
            _id: 0,
            userId: '$user._id',
            name: {
              $concat: ['$user.firstName', ' ', '$user.lastName'],
            },
            approvedCount: 1,
          },
        },
      ],
      { session },
    ).toArray();

    return result.map(item => ({
      ...item,
      userId: item.userId.toString(),
    }));
  }

  /** Returns in-review questions with no moderator assigned yet, ordered oldest first. */
  async findUnassignedInReviewQuestions(
    sources?: QuestionSource[],
    isTrainingUser?: boolean,
    isAdmin?: boolean,
  ): Promise<IQuestion[]> {
    await this.init();
    // Picks up in-review, duplicate and pae_submitted questions so the moderator-queue
    // cron assigns them all to STF moderators (PAE-submitted questions skip the peer
    // review cycle but still need a moderator to act on them).
    // Only questions with moderator auto-allocation explicitly ON are returned — a
    // missing field or false both exclude the question from the moderator queue.
    // New questions default the field to true on creation.
    // When `sources` is provided, restricts to that source group (time-bound / manual).
    const filter: Record<string, unknown> = {
      status: { $in: ['in-review', 'pae_submitted'] },
      autoAllocateModerator: true,
      $or: [{ moderatorId: { $exists: false } }, { moderatorId: null }],
    };
    if (sources && sources.length > 0) {
      filter.source = { $in: sources };
    }
    if (isAdmin !== true && isTrainingUser !== undefined) {
      filter.isTrainingQuestion = isTrainingUser
        ? true
        : { $ne: true };
    }
    return this.QuestionCollection.find(filter)
      .sort({ createdAt: 1 })
      .toArray();
  }

  /** Questions currently assigned to a moderator (moderatorId set). Includes
   *  in-review, re-routed, duplicate and pae_submitted statuses — mirrors the
   *  moderator-assigned tab filter, so re-routed questions (which always carry a
   *  moderatorId) show up here too. Oldest first. */
  async findModeratorAssignedQuestions(
    sources?: QuestionSource[],
    isTrainingUser?: boolean,
    isAdmin?: boolean
  ): Promise<IQuestion[]> {
    await this.init();
    const filter: Record<string, unknown> = {
      status: { $in: ['in-review', 're-routed', 'duplicate', 'pae_submitted'] },
      moderatorId: { $exists: true, $ne: null },
    };
    if (sources && sources.length > 0) {
      filter.source = { $in: sources };
    }
    if (isAdmin !== true && isTrainingUser !== undefined) {
      filter.isTrainingQuestion = isTrainingUser
        ? true
        : { $ne: true };
    }
    return this.QuestionCollection.find(filter)
      .sort({ createdAt: 1 })
      .toArray();
  }

  /** Paginated variant of {@link findModeratorAssignedQuestions}: exact total count plus a
   *  single DB page (skip/limit), so the queue-details UI doesn't load the whole list into
   *  memory just to show one page. Same filter/sort as the non-paged method. */
  async findModeratorAssignedQuestionsPaged(
    sources: QuestionSource[] | undefined,
    isTrainingUser: boolean | undefined,
    isAdmin: boolean | undefined,
    skip: number,
    limit: number,
  ): Promise<{ count: number; items: IQuestion[] }> {
    await this.init();
    const filter: Record<string, unknown> = {
      status: { $in: ['in-review', 're-routed', 'duplicate', 'pae_submitted'] },
      moderatorId: { $exists: true, $ne: null },
    };
    if (sources && sources.length > 0) {
      filter.source = { $in: sources };
    }
    if (isAdmin !== true && isTrainingUser !== undefined) {
      filter.isTrainingQuestion = isTrainingUser ? true : { $ne: true };
    }
    const [count, items] = await Promise.all([
      this.QuestionCollection.countDocuments(filter as any),
      this.QuestionCollection.find(filter)
        .sort({ createdAt: 1 })
        .skip(skip)
        .limit(limit)
        .toArray(),
    ]);
    return { count, items };
  }

  /** Mark ONE feedback source's entry (DATASET / WEB_APPLICATION / PAE_Validation) as
   *  closed on the question, then report whether EVERY feedback entry is now closed.
   *  Used so a reviewer's feedbacksAssigned id is removed and the review round is
   *  finished only once ALL feedback statuses are closed — not just the one acted on. */
  async closeFeedbackSourceAndCheckAll(
    questionId: string,
    source: string,
  ): Promise<boolean> {
    await this.init();
    await this.QuestionCollection.updateOne(
      { _id: new ObjectId(questionId) },
      {
        $set: { 'feedbacks.$[f].status': 'closed', updatedAt: new Date() },
      } as any,
      { arrayFilters: [{ 'f.source': source }] },
    );
    const q = await this.QuestionCollection.findOne(
      { _id: new ObjectId(questionId) },
      { projection: { feedbacks: 1 } },
    );
    const fb = ((q as any)?.feedbacks ?? []) as { status?: string }[];
    return fb.length > 0 && fb.every(f => f.status === 'closed');
  }

  async findQuestionsWithOpenFeedbacks(
    requireAutoAllocate = false,
  ): Promise<IQuestion[]> {
    await this.init();
    // Feedback questions are CLOSED questions that later received feedback (an open
    // feedback entry). The in-review pool is handled separately by
    // findUnassignedInReviewQuestions (autoAllocateModerator), so scope this to closed.
    const filter: Record<string, unknown> = {
      status: 'closed',
      'feedbacks.status': 'open',
    };
    if (requireAutoAllocate) {
      // Only questions with feedback auto-allocation EXPLICITLY true. A missing or
      // false field means OFF (same convention as autoAllocateModerator).
      filter.autoAllocateFeedback = true;
    }
    // Feedback questions are ordered by when their feedback arrived (recentFeedback),
    // not the question's original createdAt. createdAt is the fallback for legacy
    // feedback questions that predate the recentFeedback stamp.
    return this.QuestionCollection.find(filter as any)
      .sort({ recentFeedback: 1, createdAt: 1 })
      .toArray();
  }

  /** Sets or clears moderatorId on a question document. Also stamps moderatorAssignedAt when assigning. */
  async updateModeratorId(questionId: string, moderatorId: string | null): Promise<void> {
    await this.init();
    const now = new Date();
    await this.QuestionCollection.updateOne(
      { _id: new ObjectId(questionId) },
      {
        $set: {
          moderatorId: moderatorId ? new ObjectId(moderatorId) : null,
          moderatorAssignedAt: moderatorId ? now : null,
          updatedAt: now,
        },
      },
    );
  }

  /** Unassigned questions in the given statuses eligible for role auto-allocation
   *  (gate keeper / auditor). Returns oldest-first questions whose assignee field is
   *  null/missing and whose autoAllocate flag is not explicitly false. */
  async findUnassignedQuestionsForRole(
    statuses: QuestionStatus[],
    assigneeField: 'gateKeeperId' | 'auditorId',
    autoAllocateField: 'autoAllocateGateKeeper' | 'autoAllocateAuditor',
  ): Promise<IQuestion[]> {
    await this.init();
    const filter: Record<string, unknown> = {
      status: { $in: statuses },
      // Gate keeper / auditor only handle time-bound (chatbot) questions.
      source: { $in: ['AJRASAKHA', 'WHATSAPP'] },
      [assigneeField]: { $in: [null, undefined] },
      // Only fetch when auto-allocation is explicitly ON — a missing field or `false`
      // both mean "don't auto-assign".
      [autoAllocateField]: { $eq: true },
      isOnHold: { $ne: true },
    };
    return this.QuestionCollection.find(filter as any)
      .sort({ createdAt: 1 })
      .toArray();
  }

  /** Paginated variant of {@link findUnassignedQuestionsForRole}: exact total count plus a
   *  single DB page (skip/limit). Same filter/sort as the non-paged method. */
  async findUnassignedQuestionsForRolePaged(
    statuses: QuestionStatus[],
    assigneeField: 'gateKeeperId' | 'auditorId',
    autoAllocateField: 'autoAllocateGateKeeper' | 'autoAllocateAuditor',
    skip: number,
    limit: number,
  ): Promise<{ count: number; items: IQuestion[] }> {
    await this.init();
    const filter: Record<string, unknown> = {
      status: { $in: statuses },
      source: { $in: ['AJRASAKHA', 'WHATSAPP'] },
      [assigneeField]: { $in: [null, undefined] },
      [autoAllocateField]: { $eq: true },
      isOnHold: { $ne: true },
    };
    const [count, items] = await Promise.all([
      this.QuestionCollection.countDocuments(filter as any),
      this.QuestionCollection.find(filter as any)
        .sort({ createdAt: 1 })
        .skip(skip)
        .limit(limit)
        .toArray(),
    ]);
    return { count, items };
  }

  /** Questions created in a window, for the TAT (turnaround-time) lifecycle report.
   *  Mirrors scripts/timebound-question-cycle-report.js: default scope is time-bound
   *  (AJRASAKHA/WHATSAPP + isAutoAllocate), test questions excluded. `allSources` drops
   *  the time-bound filter; `closedOnly` restricts to closed statuses. Oldest-first. */
  async findQuestionsForTatReport(
    from: Date,
    to: Date,
    sources?: string[],
    statuses?: string[],
  ): Promise<IQuestion[]> {
    await this.init();
    const CLOSED_STATUSES = ['closed', 'dynamic_closed', 'duplicate_closed'];
    // The special status `all-closed` expands to the three closed statuses.
    const expandedStatuses = statuses?.length
      ? [
          ...new Set(
            statuses.flatMap(s => (s === 'all-closed' ? CLOSED_STATUSES : [s])),
          ),
        ]
      : undefined;
    const window = { $gte: from, $lte: to };
    const match: Record<string, unknown> = {
      // A question counts if it was CREATED or CLOSED within the range — so picking
      // e.g. 14→18 returns everything created OR closed in that window (matching the
      // chosen status), not just one of the two.
      $or: [{ createdAt: window }, { closedAt: window }],
      isTesting: { $ne: true },
      ...(sources && sources.length ? { source: { $in: sources } } : {}),
      ...(expandedStatuses ? { status: { $in: expandedStatuses } } : {}),
    };
    return this.QuestionCollection.find(match as any)
      .project({
        _id: 1,
        question: 1,
        source: 1,
        status: 1,
        referenceQuestionId: 1,
        tag: 1,
        createdAt: 1,
        closedAt: 1,
        userId: 1,
        moderatorId: 1,
        gateKeeperId: 1,
        auditorId: 1,
        firstAllocationAt: 1,
        moderatorAssignedAt: 1,
      })
      .sort({ createdAt: 1 })
      .toArray() as any;
  }

  /** Questions currently assigned to a given role assignee (gateKeeperId / auditorId),
   *  restricted to the statuses that role handles. Used to compute per-user busy state. */
  async findQuestionsAssignedToRole(
    assigneeField: 'gateKeeperId' | 'auditorId',
    statuses: QuestionStatus[],
  ): Promise<IQuestion[]> {
    await this.init();
    return this.QuestionCollection.find({
      [assigneeField]: { $ne: null, $exists: true },
      status: { $in: statuses },
      // Gate keeper / auditor only handle time-bound (chatbot) questions.
      source: { $in: ['AJRASAKHA', 'WHATSAPP'] },
    } as any)
      .toArray();
  }

  /** Paginated variant of {@link findQuestionsAssignedToRole}: exact total count plus a
   *  single DB page (skip/limit), ordered oldest-first for stable pagination. */
  async findQuestionsAssignedToRolePaged(
    assigneeField: 'gateKeeperId' | 'auditorId',
    statuses: QuestionStatus[],
    skip: number,
    limit: number,
  ): Promise<{ count: number; items: IQuestion[] }> {
    await this.init();
    const filter = {
      [assigneeField]: { $ne: null, $exists: true },
      status: { $in: statuses },
      source: { $in: ['AJRASAKHA', 'WHATSAPP'] },
    };
    const [count, items] = await Promise.all([
      this.QuestionCollection.countDocuments(filter as any),
      this.QuestionCollection.find(filter as any)
        .sort({ createdAt: 1 })
        .skip(skip)
        .limit(limit)
        .toArray(),
    ]);
    return { count, items };
  }

  /** "Leaked" role assignments: a question still points to a gate keeper / auditor
   *  (assigneeField set) and hasn't been marked finished (finishedAtField null/missing),
   *  yet its status has moved OUT of that role's handling scope (e.g. pushed to auditor).
   *  Used by the queue cron to free assignees whose post-commit release was missed. */
  async findLeakedRoleAssignments(
    assigneeField: 'gateKeeperId' | 'auditorId',
    finishedAtField: 'gateKeeperFinishedAt' | 'auditorFinishedAt',
    statuses: QuestionStatus[],
  ): Promise<IQuestion[]> {
    await this.init();
    return this.QuestionCollection.find({
      [assigneeField]: { $ne: null, $exists: true },
      // `{ field: null }` matches both an explicit null and a missing field.
      [finishedAtField]: null,
      status: { $nin: statuses },
    } as any)
      .toArray();
  }

  /** Dashboard data for a gate keeper / auditor: the total questions ever assigned to
   *  them (assigneeField == userId), how many they've submitted (finishedAt set), and a
   *  paginated list of those questions (newest assignment first, optional text search).
   *  Supports optional date range filtering by assigned date, completed date, or both. */
  async getRoleAssigneeDashboard(
    userId: string,
    assigneeField: 'gateKeeperId' | 'auditorId',
    finishedField: 'gateKeeperFinishedAt' | 'auditorFinishedAt',
    assignedAtField: 'gateKeeperAssignedAt' | 'auditorAssignedAt',
    page: number,
    limit: number,
    search?: string,
    startDate?: Date,
    endDate?: Date,
    dateFilterType: 'assigned' | 'completed' | 'both' = 'both',
  ): Promise<{
    assignedCount: number;
    submittedCount: number;
    questions: any[];
    totalPages: number;
    totalCount: number;
  }> {
    await this.init();
    if (!isValidObjectId(userId)) {
      return { assignedCount: 0, submittedCount: 0, questions: [], totalPages: 0, totalCount: 0 };
    }
    const oid = new ObjectId(userId);
    const baseMatch: Record<string, unknown> = { [assigneeField]: oid };
    if (search && search.trim()) {
      baseMatch.question = { $regex: search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
    }

    // Apply date range filters based on filter type
    if (startDate && endDate) {
      if (dateFilterType === 'assigned') {
        baseMatch[assignedAtField] = {
          $gte: startDate,
          $lte: endDate,
        };
      } else if (dateFilterType === 'completed') {
        baseMatch[finishedField] = {
          $gte: startDate,
          $lte: endDate,
        };
      } else {
        // 'both' - questions that were either assigned OR completed within the range
        baseMatch.$or = [
          { [assignedAtField]: { $gte: startDate, $lte: endDate } },
          { [finishedField]: { $gte: startDate, $lte: endDate } },
        ];
      }
    }

    const safePage = Math.max(1, Math.floor(page) || 1);
    const safeLimit = Math.min(Math.max(1, Math.floor(limit) || 11), 100);

    // Build count queries with date filters
    const assignedCountMatch: Record<string, unknown> = { [assigneeField]: oid };
    const submittedCountMatch: Record<string, unknown> = { [assigneeField]: oid, [finishedField]: { $ne: null } };

    if (startDate && endDate) {
      if (dateFilterType === 'assigned') {
        assignedCountMatch[assignedAtField] = { $gte: startDate, $lte: endDate };
        submittedCountMatch[assignedAtField] = { $gte: startDate, $lte: endDate };
      } else if (dateFilterType === 'completed') {
        assignedCountMatch[finishedField] = { $gte: startDate, $lte: endDate };
        submittedCountMatch[finishedField] = { $gte: startDate, $lte: endDate };
      } else {
        assignedCountMatch.$or = [
          { [assignedAtField]: { $gte: startDate, $lte: endDate } },
          { [finishedField]: { $gte: startDate, $lte: endDate } },
        ];
        submittedCountMatch.$or = [
          { [assignedAtField]: { $gte: startDate, $lte: endDate } },
          { [finishedField]: { $gte: startDate, $lte: endDate } },
        ];
      }
    }

    const [assignedCount, submittedCount, totalCount, questions] = await Promise.all([
      this.QuestionCollection.countDocuments(assignedCountMatch as any),
      this.QuestionCollection.countDocuments(submittedCountMatch as any),
      this.QuestionCollection.countDocuments(baseMatch as any),
      this.QuestionCollection.find(baseMatch as any, {
        projection: {
          _id: 1, question: 1, status: 1, source: 1, priority: 1, createdAt: 1,
          [assignedAtField]: 1, [finishedField]: 1,
          'details.state': 1, 'details.crop': 1,
        },
      })
        .sort({ [assignedAtField]: -1, createdAt: -1 } as any)
        .skip((safePage - 1) * safeLimit)
        .limit(safeLimit)
        .toArray(),
    ]);

    return {
      assignedCount,
      submittedCount,
      // Stringify _id so the client gets a plain id (avoids "[object Object]" in URLs).
      questions: questions.map(q => ({ ...q, _id: q._id?.toString() })),
      totalCount,
      totalPages: Math.max(1, Math.ceil(totalCount / safeLimit)),
    };
  }

  /** Dashboard for a single moderator: assigned + completed counts and a paginated
   *  list of the questions they hold (moderatorId). Unlike gate keeper / auditor,
   *  a moderator has no persisted "finished" field — a question is treated as
   *  completed once it is closed or passed (moderatorCompletedAt = closedAt || passedAt),
   *  so completion filters/counts run over closedAt / passedAt instead of a single field. */
  async getModeratorDashboard(
    userId: string,
    page: number,
    limit: number,
    search?: string,
    startDate?: Date,
    endDate?: Date,
    dateFilterType: 'assigned' | 'completed' | 'both' = 'both',
  ): Promise<{
    assignedCount: number;
    submittedCount: number;
    questions: any[];
    totalPages: number;
    totalCount: number;
  }> {
    await this.init();
    if (!isValidObjectId(userId)) {
      return { assignedCount: 0, submittedCount: 0, questions: [], totalPages: 0, totalCount: 0 };
    }
    const oid = new ObjectId(userId);

    // A moderator "completes" a question when it is closed or passed.
    const completedOr = [{ closedAt: { $ne: null } }, { passedAt: { $ne: null } }];
    const range =
      startDate && endDate ? { $gte: startDate, $lte: endDate } : null;

    // Date-window clauses (ANDed into a match) depending on the selected filter type.
    const dateClauses = (): Record<string, unknown>[] => {
      if (!range) return [];
      if (dateFilterType === 'assigned') return [{ moderatorAssignedAt: range }];
      if (dateFilterType === 'completed') {
        return [{ $or: [{ closedAt: range }, { passedAt: range }] }];
      }
      // 'both' — assigned OR completed within the range.
      return [
        {
          $or: [
            { moderatorAssignedAt: range },
            { closedAt: range },
            { passedAt: range },
          ],
        },
      ];
    };

    const baseMatch: Record<string, unknown> = { moderatorId: oid };
    if (search && search.trim()) {
      baseMatch.question = {
        $regex: search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
        $options: 'i',
      };
    }
    const baseDate = dateClauses();
    if (baseDate.length) baseMatch.$and = baseDate;

    const assignedCountMatch: Record<string, unknown> = { moderatorId: oid };
    const assignedDate = dateClauses();
    if (assignedDate.length) assignedCountMatch.$and = assignedDate;

    // Completed (closed/passed) count — completion $or plus any date window, ANDed
    // together so the two $or groups don't collide at the top level.
    const submittedCountMatch: Record<string, unknown> = {
      moderatorId: oid,
      $and: [{ $or: completedOr }, ...dateClauses()],
    };

    const safePage = Math.max(1, Math.floor(page) || 1);
    const safeLimit = Math.min(Math.max(1, Math.floor(limit) || 11), 100);

    const [assignedCount, submittedCount, totalCount, questions] = await Promise.all([
      this.QuestionCollection.countDocuments(assignedCountMatch as any),
      this.QuestionCollection.countDocuments(submittedCountMatch as any),
      this.QuestionCollection.countDocuments(baseMatch as any),
      this.QuestionCollection.find(baseMatch as any, {
        projection: {
          _id: 1, question: 1, status: 1, source: 1, priority: 1, createdAt: 1,
          moderatorAssignedAt: 1, closedAt: 1, passedAt: 1,
          'details.state': 1, 'details.crop': 1,
        },
      })
        .sort({ moderatorAssignedAt: -1, createdAt: -1 } as any)
        .skip((safePage - 1) * safeLimit)
        .limit(safeLimit)
        .toArray(),
    ]);

    return {
      assignedCount,
      submittedCount,
      questions: questions.map(q => ({
        ...q,
        _id: q._id?.toString(),
        // Surface the computed completion time so the client can show a "done" marker.
        moderatorCompletedAt: (q as any).closedAt ?? (q as any).passedAt ?? null,
      })),
      totalCount,
      totalPages: Math.max(1, Math.ceil(totalCount / safeLimit)),
    };
  }

  /** Gate-keeper-style dashboard for a single PAE (the answering flow). PAE assignment
   *  lives in the submission `queue`; "submitted" means the PAE authored an answer in
   *  the submission `history`. Returns assigned + submitted counts and a paginated list
   *  of the PAE's questions, each flagged `submitted` (true) or pending (false). */
  async getPaeAnswerDashboard(
    userId: string,
    page: number,
    limit: number,
    search?: string,
    startDate?: Date,
    endDate?: Date,
  ): Promise<{
    assignedCount: number;
    submittedCount: number;
    feedbackAssigned: number;
    feedbackPending: number;
    feedbackCompleted: number;
    feedbackCompletedQuestions: any[];
    questions: any[];
    totalPages: number;
    totalCount: number;
  }> {
    await this.init();
    if (!isValidObjectId(userId)) {
      return {
        assignedCount: 0,
        submittedCount: 0,
        feedbackAssigned: 0,
        feedbackPending: 0,
        feedbackCompleted: 0,
        feedbackCompletedQuestions: [],
        questions: [],
        totalPages: 0,
        totalCount: 0,
      };
    }
    const paeOid = new ObjectId(userId);
    const safePage = Math.max(1, Math.floor(page) || 1);
    const safeLimit = Math.min(Math.max(1, Math.floor(limit) || 11), 100);

    // Base pipeline: submissions this PAE is involved in, joined to their question,
    // with a `paeAnswered` flag (they authored a history entry carrying an answer).
    const baseStages: any[] = [
      { $match: { $or: [{ queue: paeOid }, { 'history.updatedBy': paeOid }] } },
      {
        $addFields: {
          paeAnswered: {
            $gt: [
              {
                $size: {
                  $filter: {
                    input: { $ifNull: ['$history', []] },
                    as: 'h',
                    cond: {
                      $and: [
                        { $eq: ['$$h.updatedBy', paeOid] },
                        { $ne: [{ $ifNull: ['$$h.answer', null] }, null] },
                        { $ne: [{ $ifNull: ['$$h.answer', ''] }, ''] },
                      ],
                    },
                  },
                },
              },
              0,
            ],
          },
          inQueue: { $in: [paeOid, { $ifNull: ['$queue', []] }] },
        },
      },
      // Keep only questions the PAE answered OR is still assigned (in queue).
      { $match: { $or: [{ paeAnswered: true }, { inQueue: true }] } },
      { $lookup: { from: 'questions', localField: 'questionId', foreignField: '_id', as: 'q' } },
      { $addFields: { q: { $arrayElemAt: ['$q', 0] } } },
      { $match: { q: { $ne: null } } },
    ];

    if (startDate && endDate) {
      baseStages.push({ $match: { 'q.createdAt': { $gte: startDate, $lte: endDate } } });
    }

    const searchStages: any[] =
      search && search.trim()
        ? [
            {
              $match: {
                'q.question': {
                  $regex: search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
                  $options: 'i',
                },
              },
            },
          ]
        : [];

    const facet = (
      await this.QuestionSubmissionCollection.aggregate([
        ...baseStages,
        {
          $facet: {
            assignedCount: [...searchStages, { $count: 'n' }],
            submittedCount: [{ $match: { paeAnswered: true } }, ...searchStages, { $count: 'n' }],
            questions: [
              ...searchStages,
              { $sort: { 'q.createdAt': -1 } },
              { $skip: (safePage - 1) * safeLimit },
              { $limit: safeLimit },
              {
                $project: {
                  _id: '$q._id',
                  question: '$q.question',
                  status: '$q.status',
                  source: '$q.source',
                  createdAt: '$q.createdAt',
                  submitted: '$paeAnswered',
                  'details.state': '$q.details.state',
                  'details.crop': '$q.details.crop',
                },
              },
            ],
          },
        },
      ]).toArray()
    )[0] ?? {};

    const assignedCount = facet.assignedCount?.[0]?.n ?? 0;
    const submittedCount = facet.submittedCount?.[0]?.n ?? 0;
    const questions = (facet.questions ?? []).map((q: any) => ({
      ...q,
      _id: q._id?.toString(),
    }));

    // Feedback / validation counts.
    // Pending = the questions currently in the PAE's paeValidationAssigned array — the
    // same source the validation list uses (completed ones are pulled from it).
    const userDoc = await this.UsersCollection.findOne(
      { _id: paeOid },
      { projection: { paeValidationAssigned: 1 } },
    );
    const feedbackPending = Array.isArray((userDoc as any)?.paeValidationAssigned)
      ? (userDoc as any).paeValidationAssigned.length
      : 0;

    // Completed = questions whose submission validation was done by this PAE (submission
    // paeValidation.paeId = this PAE) and whose question-level paeValidation is 'completed'
    // (reliably set on approve/feedback). Returns both the count and the question list.
    const fbFacet = (
      await this.QuestionSubmissionCollection.aggregate([
        { $match: { 'paeValidation.paeId': { $in: [paeOid, userId] } } },
        { $lookup: { from: 'questions', localField: 'questionId', foreignField: '_id', as: 'q' } },
        { $addFields: { q: { $arrayElemAt: ['$q', 0] } } },
        { $match: { 'q.paeValidation': 'completed' } },
        {
          $facet: {
            count: [{ $count: 'n' }],
            list: [
              { $sort: { 'q.updatedAt': -1 } },
              { $limit: 50 },
              {
                $project: {
                  _id: '$q._id',
                  question: '$q.question',
                  status: '$q.status',
                  source: '$q.source',
                  createdAt: '$q.createdAt',
                  'details.state': '$q.details.state',
                  'details.crop': '$q.details.crop',
                },
              },
            ],
          },
        },
      ]).toArray()
    )[0] ?? {};
    const feedbackCompleted = fbFacet.count?.[0]?.n ?? 0;
    const feedbackCompletedQuestions = (fbFacet.list ?? []).map((q: any) => ({
      ...q,
      _id: q._id?.toString(),
    }));
    const feedbackAssigned = feedbackPending + feedbackCompleted;

    return {
      assignedCount,
      submittedCount,
      feedbackAssigned,
      feedbackPending,
      feedbackCompleted,
      feedbackCompletedQuestions,
      questions,
      totalCount: assignedCount,
      totalPages: Math.max(1, Math.ceil(assignedCount / safeLimit)),
    };
  }

  /** Sets or clears a role assignee (gateKeeperId / auditorId) and its assignedAt
   *  timestamp on a question. Resets the matching finishedAt (a new/removed assignment
   *  starts a fresh turn). */
  async setRoleAssignee(
    questionId: string,
    assigneeField: 'gateKeeperId' | 'auditorId',
    assignedAtField: 'gateKeeperAssignedAt' | 'auditorAssignedAt',
    assigneeId: string | null,
    session?: ClientSession,
  ): Promise<void> {
    await this.init();
    const now = new Date();
    const finishedAtField =
      assigneeField === 'gateKeeperId'
        ? 'gateKeeperFinishedAt'
        : 'auditorFinishedAt';
    await this.QuestionCollection.updateOne(
      { _id: new ObjectId(questionId) },
      {
        $set: {
          [assigneeField]: assigneeId ? new ObjectId(assigneeId) : null,
          [assignedAtField]: assigneeId ? now : null,
          [finishedAtField]: null,
          updatedAt: now,
        },
      },
      { session },
    );
  }

  /** Stamps the finished-at time for a role assignee (gate keeper / auditor) when they
   *  act on the question. The assignee id is intentionally kept for history. */
  async markRoleFinished(
    questionId: string,
    finishedAtField: 'gateKeeperFinishedAt' | 'auditorFinishedAt',
    finishedAt: Date,
    session?: ClientSession,
  ): Promise<void> {
    await this.init();
    await this.QuestionCollection.updateOne(
      { _id: new ObjectId(questionId) },
      { $set: { [finishedAtField]: finishedAt, updatedAt: new Date() } },
      { session },
    );
  }
  /** One page (skip/limit) + exact total for a Queue-Details question section.
   *  kind: 'received' | 'allocated' | 'autoOff'. Status scope: open/delayed/duplicate.
   *  Optional createdAt range (startTime/endTime) scopes every kind by date. */
  async getQueueQuestionSection(
    kind: 'received' | 'allocated' | 'autoOff' | 'autoAllocateOpen' | 'autoAllocateDelayed',
    skip: number,
    limit: number,
    startTime?: Date,
    endTime?: Date,
    sources: string[] = ['AJRASAKHA', 'WHATSAPP'],
    requirePaeReviewNotDone: boolean = false,
    isTrainingUser?: boolean,
    isAdmin?: boolean,
  ): Promise<{ count: number; items: RawQueueQuestionRow[] }> {
    await this.init();

    // Optional createdAt date-range filter applied to all kinds.
    const createdAtFilter: Record<string, unknown> = {};
    if (startTime) createdAtFilter.$gte = startTime;
    if (endTime) createdAtFilter.$lte = endTime;
    const dateScope = startTime || endTime ? { createdAt: createdAtFilter } : {};

    // Manual single-allocation: restrict to questions not yet PAE-reviewed
    // (pae_review false or missing), mirroring the manual cron's fetch filter.
    const paeScope = requirePaeReviewNotDone ? { pae_review: { $ne: true } } : {};

    const receivedMatch = {
      source: { $in: sources },
      // isAutoAllocate: true,
      //  status: {$in: ['open', 'delayed', 'duplicate']},
      ...paeScope,
      ...dateScope,
    };
    const allocatedMatch = {
      source: { $in: sources },
      isAutoAllocate: { $eq: true },
      // firstAllocationAt: {$exists: true, $ne: null},
      status: { $in: ['open', 'delayed'] },
      ...paeScope,
      // ...dateScope,
    };
    const autoOffMatch = {
      source: { $in: sources },
      isAutoAllocate: { $eq: true },
      status: { $in: ['open', 'delayed'] },
      ...paeScope,
      //  ...dateScope,
    };
    const autoAllocateOpenMatch = {
      source: { $in: sources },
      isAutoAllocate: { $eq: true },
      status: 'open',
      ...paeScope,
    };
    const autoAllocateDelayedMatch = {
      source: { $in: sources },
      isAutoAllocate: { $eq: true },
      status: 'delayed',
      ...paeScope,
    };

    const lookupStages = [
      {
        $lookup: {
          from: 'question_submissions',
          localField: '_id',
          foreignField: 'questionId',
          as: 'sub',
        },
      },
      { $addFields: { sub: { $arrayElemAt: ['$sub', 0] } } },
    ];
    const projectStage = {
      $project: {
        _id: 1,
        question: 1,
        status: 1,
        source: 1,
        isTrainingQuestion: 1,
        priority: 1,
        createdAt: 1,
        firstAllocationAt: 1,
        state: '$details.state',
        district: '$details.district',
        crop: '$details.crop',
        queue: '$sub.queue',
        history: '$sub.history',
      },
    };

    if (kind === 'allocated') {
      // Allocated & pending: the question is open/delayed and assigned
      // (firstAllocationAt set), the submission has at least one history entry
      // (history.length >= 1 — excludes freshly-allocated "awaiting reviewer
      // assignment" docs with no entry yet), and the CURRENT expert hasn't acted yet —
      // i.e. the latest history entry carries none of answer / approvedAnswer /
      // modifiedAnswer / rejectedAnswer (typically a fresh 'in-review' entry). Earlier
      // entries from prior reviewers may well have answers; only the last entry checked.
      const base: any[] = [
        { $match: allocatedMatch },
        ...(
          !isAdmin
            ? [
              {
                $match: isTrainingUser
                  ? { isTrainingQuestion: true }
                  : { isTrainingQuestion: { $ne: true } },
              },
            ]
            : []
        ),
        ...lookupStages,
        { $match: { 'sub.queue.0': { $exists: true } } },
        { $addFields: { lastHistory: { $arrayElemAt: [{ $ifNull: ['$sub.history', []] }, -1] } } },
        {
          $match: {
            'lastHistory.answer': { $in: [null] },
            'lastHistory.approvedAnswer': { $in: [null] },
            'lastHistory.modifiedAnswer': { $in: [null] },
            'lastHistory.rejectedAnswer': { $in: [null] },
          },
        },
      ];
      const [items, countRes] = await Promise.all([
        this.QuestionCollection.aggregate<RawQueueQuestionRow>([
          ...base,
          { $sort: { createdAt: -1 } },
          { $skip: skip },
          { $limit: limit },
          projectStage,
        ]).toArray(),
        this.QuestionCollection.aggregate<{ count: number }>([
          ...base,
          { $count: 'count' },
        ]).toArray(),
      ]);
      return { count: countRes[0]?.count ?? 0, items };
    }

    const match =
      kind === 'received' ? receivedMatch :
        kind === 'autoAllocateOpen' ? autoAllocateOpenMatch :
          kind === 'autoAllocateDelayed' ? autoAllocateDelayedMatch :
            autoOffMatch;

    const finalMatch = {
      ...match,
      ...(!isAdmin && {
        isTrainingQuestion: isTrainingUser
          ? true
          : { $ne: true },
      }),
    }
    const [count, items] = await Promise.all([
      this.QuestionCollection.countDocuments(finalMatch as any),
      this.QuestionCollection.aggregate<RawQueueQuestionRow>([
        { $match: finalMatch },
        { $sort: { createdAt: -1 } },
        { $skip: skip },
        { $limit: limit },
        ...lookupStages,
        projectStage,
      ]).toArray(),
    ]);
    /* console.log(
       `[getQueueQuestionSection] kind=${kind} count=${count} ` +
       `startTime=${startTime?.toISOString() ?? 'none'} endTime=${endTime?.toISOString() ?? 'none'} ` +
       `match=${JSON.stringify(match)}`,
     );*/

    // Why the "Auto-Allocate ON" count differs from the never-allocated queue:
    // split the matched set by allocation state. Only (queueEmpty && !hasAllocatedAt)
    // questions actually qualify for the never-allocated queue; the rest are already
    // allocated/in-progress or stuck in limbo (allocatedAt set but queue cleared).
    if (kind === 'autoOff') {
      const breakdown = await this.QuestionCollection.aggregate([
        { $match: finalMatch },
        {
          $lookup: {
            from: 'question_submissions',
            localField: '_id',
            foreignField: 'questionId',
            as: 'sub',
          },
        },
        { $addFields: { sub: { $arrayElemAt: ['$sub', 0] } } },
        {
          $addFields: {
            queueEmpty: { $eq: [{ $size: { $ifNull: ['$sub.queue', []] } }, 0] },
            hasAllocatedAt: {
              $cond: [{ $ifNull: ['$sub.currentExpertAllocatedAt', false] }, true, false],
            },
          },
        },
        {
          $group: {
            _id: { queueEmpty: '$queueEmpty', hasAllocatedAt: '$hasAllocatedAt' },
            count: { $sum: 1 },
          },
        },
      ]).toArray();
      /* console.log(
         '[getQueueQuestionSection][autoOff breakdown] (queueEmpty & !hasAllocatedAt = never-allocated queue):',
         JSON.stringify(breakdown),
       );*/
    }

    return { count, items };
  }

  /**
   * Per-level counts for the "Questions Allocated" section. Reuses the same allocated
   * filter as getQueueQuestionSection('allocated', ...) — open/delayed, auto-allocate,
   * a non-empty queue, and a fresh (unacted) last history entry — then groups by the
   * currently-allocated expert's level = max(1, history.length - 1). Totals therefore
   * match the section's own count.
   */
  async getAllocatedLevelCounts(
    sources: string[] = ['AJRASAKHA', 'WHATSAPP'],
    requirePaeReviewNotDone: boolean = false,
    isTrainingUser?: boolean,
    isAdmin?: boolean,
  ): Promise<{ level: number; count: number }[]> {
    await this.init();

    const paeScope = requirePaeReviewNotDone ? { pae_review: { $ne: true } } : {};
    const allocatedMatch = {
      source: { $in: sources },
      isAutoAllocate: { $eq: true },
      status: { $in: ['open', 'delayed'] },
      ...paeScope,
    };

    const rows = await this.QuestionCollection.aggregate<{ level: number; count: number }>([
      { $match: allocatedMatch },
      ...(!isAdmin
        ? [
            {
              $match: isTrainingUser
                ? { isTrainingQuestion: true }
                : { isTrainingQuestion: { $ne: true } },
            },
          ]
        : []),
      {
        $lookup: {
          from: 'question_submissions',
          localField: '_id',
          foreignField: 'questionId',
          as: 'sub',
        },
      },
      { $addFields: { sub: { $arrayElemAt: ['$sub', 0] } } },
      { $match: { 'sub.queue.0': { $exists: true } } },
      { $addFields: { lastHistory: { $arrayElemAt: [{ $ifNull: ['$sub.history', []] }, -1] } } },
      {
        $match: {
          'lastHistory.answer': { $in: [null] },
          'lastHistory.approvedAnswer': { $in: [null] },
          'lastHistory.modifiedAnswer': { $in: [null] },
          'lastHistory.rejectedAnswer': { $in: [null] },
        },
      },
      {
        $addFields: {
          // Author=0, Level 1=reviewer 1 … so the current expert's level is history.length-1.
          level: {
            $max: [
              0,
              { $subtract: [{ $size: { $ifNull: ['$sub.history', []] } }, 1] },
            ],
          },
        },
      },
      { $group: { _id: '$level', count: { $sum: 1 } } },
      { $project: { _id: 0, level: '$_id', count: 1 } },
      { $sort: { level: 1 } },
    ]).toArray();

    return rows;
  }

  /** Per-status counts for the "Questions Received" section.
   *  Uses the same receivedMatch as getQueueQuestionSection so the totals are
   *  always in sync. Returns an array sorted by count descending. */
  async getReceivedStatusCounts(
    startTime?: Date,
    endTime?: Date,
    sources: string[] = ['AJRASAKHA', 'WHATSAPP'],
  ): Promise<{ status: string; count: number }[]> {
    await this.init();

    const createdAtFilter: Record<string, unknown> = {};
    if (startTime) createdAtFilter.$gte = startTime;
    if (endTime) createdAtFilter.$lte = endTime;
    const dateScope = startTime || endTime ? { createdAt: createdAtFilter } : {};

    const match = {
      source: { $in: sources },
      ...dateScope,
    };

    const rows = await this.QuestionCollection.aggregate<{ _id: string; count: number }>([
      { $match: match },
      { $group: { _id: '$status', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]).toArray();

    return rows.map(r => ({ status: r._id ?? 'unknown', count: r.count }));
  }

  async getCountByStatus(): Promise<any> {
    const statusCount = await this.QuestionCollection.aggregate([
      {
        $match: {
          isTesting: { $ne: true },
        },
      },
      {
        $group: {
          _id: "$status",
          count: { $sum: 1 }
        }
      }
    ]).toArray();
    return statusCount;
  }

  //add or update feedback status of the question
  async addOrUpdateFeedbackStatus(
    questionId: string,
    source: 'DATASET' | 'WEB_APPLICATION' | "PAE_Validation",
    session?: ClientSession,
  ): Promise<number> {
    try {
      const normalizedSource = source.toUpperCase() as
        | 'DATASET'
        | 'WEB_APPLICATION'
        | "PAE_Validation";
      await this.init();

      const result = await this.QuestionCollection.updateOne(
        { _id: new ObjectId(questionId) },
        [
          {
            $set: {
              autoAllocateFeedback: true,
              // Feedback (re)opened now — stamp recency so the moderator queue can
              // order feedback questions by when feedback arrived, not question age.
              // Only stamp it when there is no existing value (null / missing): the first
              // feedback sets the clock; a later feedback arriving while one is still open
              // must NOT reset it. It's cleared back to null once all feedbacks close.
              recentFeedback: {
                $cond: [
                  { $eq: [{ $ifNull: ['$recentFeedback', null] }, null] },
                  '$$NOW',
                  '$recentFeedback',
                ],
              },
              feedbacks: {
                $let: {
                  vars: {
                    feedbacks: { $ifNull: ['$feedbacks', []] },
                  },
                  in: {
                    $cond: [
                      {
                        $in: [
                          normalizedSource,
                          {
                            $map: {
                              input: '$$feedbacks',
                              as: 'feedback',
                              in: '$$feedback.source',
                            },
                          },
                        ],
                      },
                      {
                        $map: {
                          input: '$$feedbacks',
                          as: 'feedback',
                          in: {
                            $cond: [
                              {
                                $eq: [
                                  '$$feedback.source',
                                  normalizedSource,
                                ],
                              },
                              {
                                $mergeObjects: [
                                  '$$feedback',
                                  { status: 'open' },
                                ],
                              },
                              '$$feedback',
                            ],
                          },
                        },
                      },
                      {
                        $concatArrays: [
                          '$$feedbacks',
                          [
                            {
                              source: normalizedSource,
                              status: 'open',
                            },
                          ],
                        ],
                      },
                    ],
                  },
                },
              },
            },
          },
        ],
        { session },
      );

      return result.matchedCount;
    } catch (error) {
      throw new InternalServerError(
        `Error while updating Question: More info: ${error}`,
      );
    }
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // PAE Validation Methods
  // ─────────────────────────────────────────────────────────────────────────────

  /** Find all questions with paeValidation status of 'pending' that are ready for
   *  PAE expert validation. Questions are sorted by createdAt in ascending order
   *  (oldest first).
   *
   *  Uses a lean projection to only retrieve fields needed by the PAE assignment
   *  algorithm (domain/state matching via isQuestionMatchForPaeExpert).
   */
  async findQuestionsPendingPaeValidation(
    session?: ClientSession,
  ): Promise<IQuestion[]> {
    await this.init();

    // Lean projection: only fields needed for domain/state matching
    // isQuestionMatchForPaeExpert needs: details.domain, details.state, _id
    const leanProjection = {
      _id: 1,
      'details.domain': 1,
      'details.state': 1,
    };

    return this.QuestionCollection.find(
      { paeValidation: 'pending', autoAllocatePaeValidationExpert: true },
      { session, projection: leanProjection },
    )
      .sort({ createdAt: 1 })
      .toArray();
  }

  /** Update the paeValidation status on a question. */
  async updatePaeValidationStatus(
    questionId: string,
    paeValidation: 'pending' | 'in-progress' | 'completed',
    session?: ClientSession,
  ): Promise<{ modifiedCount: number }> {
    await this.init();
    const result = await this.QuestionCollection.updateOne(
      { _id: new ObjectId(questionId) },
      {
        $set: {
          paeValidation,
          updatedAt: new Date(),
        },
      },
      { session },
    );
    return { modifiedCount: result.modifiedCount };
  }

  /** Update the paeValidation array in the question's submission document.
   *  Pushes a new PAE validation entry to the paeValidation array.
   */
  async addPaeValidationEntry(
    questionId: string,
    paeValidationEntry: {
      paeAssignedAt: Date;
      paeId: string | ObjectId;
      paeStatus: 'in-progress' | 'completed';
      paeFinishedAt?: Date | null;
    },
    session?: ClientSession,
  ): Promise<void> {
    await this.init();
    const qid = new ObjectId(questionId);
    // Ensure paeId is stored as ObjectId
    const entryWithObjectId = {
      ...paeValidationEntry,
      paeId: ObjectId.isValid(paeValidationEntry.paeId)
        ? new ObjectId(paeValidationEntry.paeId)
        : paeValidationEntry.paeId,
    };
    await this.QuestionSubmissionCollection.updateOne(
      { questionId: qid },
      {
        $push: {
          paeValidation: entryWithObjectId,
        },
        $set: {
          updatedAt: new Date(),
        },
      },
      { session },
    );
  }

  /**
   * Adds a feedback entry to the question's feedbacks array.
   * Updates recentFeedback timestamp only if:
   * - There is no existing open feedback, OR
   * - All existing feedbacks are closed (meaning this is the first/recent open feedback)
   */
  async addFeedback(
    questionId: string,
    feedbackEntry: {
      source: string;
      status: string;
      recentFeedback?: Date;
    },
    session?: ClientSession,
  ): Promise<{ modifiedCount: number }> {
    await this.init();
    const qid = new ObjectId(questionId);
    const now = new Date();

    // Only consider updating recentFeedback for open status feedbacks
    const shouldCheckForOpenFeedbacks = feedbackEntry.status === 'open';

    // Check if there's already an open feedback BEFORE we add the new one
    // We need to do this check first to determine whether to update recentFeedback
    let hasExistingOpenFeedback = false;
    if (shouldCheckForOpenFeedbacks) {
      const existingQuestion = await this.QuestionCollection.findOne(
        { _id: qid },
        { 
          projection: { _id: 1 }, 
          // Use readConcern 'snapshot' for transaction consistency
          ...(session ? { session } : {}) 
        }
      );
      
      if (existingQuestion) {
        // Use aggregation to check existing feedbacks in a transaction-safe way
        const pipeline = [
          { $match: { _id: qid } },
          { 
            $project: {
              hasOpenFeedback: {
                $gt: [
                  {
                    $size: {
                      $filter: {
                        input: { $ifNull: ['$feedbacks', []] },
                        cond: { $eq: ['$$this.status', 'open'] }
                      }
                    }
                  },
                  0
                ]
              }
            }
          }
        ];
        
        const result = await this.QuestionCollection.aggregate(pipeline, { session }).toArray();
        hasExistingOpenFeedback = result[0]?.hasOpenFeedback === true;
      }
    }

    // Determine if we should update recentFeedback:
    // - If there's already an open feedback, don't update recentFeedback (leave it as is)
    // - If no open feedbacks exist, update recentFeedback to now (this is the first open feedback)
    const shouldUpdateRecentFeedback = shouldCheckForOpenFeedbacks && !hasExistingOpenFeedback;

    // Build the update operations
    const updateOps: any = {
      $push: {
        feedbacks: {
          source: feedbackEntry.source,
          status: feedbackEntry.status,
        },
      },
    };

    // Add $set operation if we need to update recentFeedback
    if (shouldUpdateRecentFeedback) {
      updateOps.$set = {
        recentFeedback: feedbackEntry.recentFeedback || now,
      };
    }

    const result = await this.QuestionCollection.updateOne(
      { _id: qid },
      updateOps,
      { session },
    );

    return { modifiedCount: result.modifiedCount };
  }

  /** Find questions by their IDs with pagination, joining final answers in a single aggregation pipeline.
   *  Uses $lookup to join with answers collection and get the final answer with sources.
   */
  async findByIdsWithAnswers(
    ids: ObjectId[],
    page: number,
    limit: number,
    session?: ClientSession,
  ): Promise<{
    questions: Array<{
      _id: ObjectId;
      question: string;
      status: QuestionStatus;
      source: QuestionSource;
      priority?: string;
      totalAnswersCount?: number;
      createdAt: Date;
      state?: string;
      district?: string;
      crop?: string;
      domain?: string;
      season?: string;
      normalised_crop?: string;
      answer?: {
        _id: ObjectId;
        answer: string;
        sources: Array<{
          source: string;
          sourceType?: string;
          sourceName?: string;
          page?: string | number;
        }>;
        authorId: ObjectId;
        isFinalAnswer: boolean;
      };
    }>;
    totalCount: number;
    totalPages: number;
    currentPage: number;
  }> {
    await this.init();

    const totalCount = ids.length;
    const totalPages = Math.ceil(totalCount / limit);
    const safePage = Math.min(Math.max(page, 1), totalPages || 1);
    const skip = (safePage - 1) * limit;

    // Get the IDs for the current page
    const pageIds = ids.slice(skip, skip + limit);

    if (pageIds.length === 0) {
      return {
        questions: [],
        totalCount,
        totalPages,
        currentPage: safePage,
      };
    }

    // Use aggregation pipeline with $lookup to join answers in a single call
    const pipeline: object[] = [
      // Match only the questions we need
      { $match: { _id: { $in: pageIds } } },
      // Lookup the final answer from answers collection
      {
        $lookup: {
          from: 'answers',
          let: { questionId: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ['$questionId', '$$questionId'] },
                    { $eq: ['$isFinalAnswer', true] },
                  ],
                },
              },
            },
            // Project only the fields we need
            {
              $project: {
                _id: 1,
                answer: 1,
                sources: 1,
                authorId: 1,
                isFinalAnswer: 1,
              },
            },
            // Limit to 1 final answer
            { $limit: 1 },
          ],
          as: 'answerData',
        },
      },
      // Unwind the answer array (if exists) or keep as empty
      {
        $addFields: {
          answer: {
            $cond: {
              if: { $gt: [{ $size: '$answerData' }, 0] },
              then: { $arrayElemAt: ['$answerData', 0] },
              else: null,
            },
          },
        },
      },
      // Project the final shape, excluding the answerData array
      {
        $project: {
          answerData: 0,
        },
      },
    ];

    const options = session ? { session } : undefined;
    const results = await this.QuestionCollection.aggregate(pipeline, options).toArray();
    // Map the results to the expected shape
    const questions = results.map((doc: any) => ({
      _id: doc._id,
      question: doc.question,
      status: doc.status,
      source: doc.source,
      priority: doc.priority,
      totalAnswersCount: doc.totalAnswersCount,
      createdAt: doc.createdAt,
      state: doc.details.state,
      district: doc.details.district,
      crop: doc.details.crop,
      domain: doc.details.domain,
      season: doc.details.season,
      normalised_crop: doc.details.normalised_crop,
      answer: doc.answer
        ? {
            _id: doc.answer._id,
            answer: doc.answer.answer,
            sources: doc.answer.sources || [],
            authorId: doc.answer.authorId,
            isFinalAnswer: doc.answer.isFinalAnswer,
          }
        : undefined,
    }));

    return {
      questions,
      totalCount,
      totalPages,
      currentPage: safePage,
    };
  }

  async findQuestionsWithOpenPaeValidation(
    requireAutoAllocate = false,
  ): Promise<IQuestion[]> {
    await this.init();

    const filter: Record<string, unknown> = {
      status: {$in:['closed','dynamic_closed','duplicate_closed']},
      paeValidation: {$ne:'completed'},
    };
    if (requireAutoAllocate) {
      // Only questions with pae validation auto-allocation EXPLICITLY true. A missing or
      // false field means OFF (same convention as autoAllocateModerator).
      filter.autoAllocatePaeValidationExpert = true;
    }

    // INCLUSION projection: retrieve ONLY the fields actually consumed by submissionToQueueItem()
    // and the PAE queue service logic. This dramatically reduces memory usage compared to the
    // previous exclusion projection which still loaded unnecessary large fields like metrics,
    // feedbacks, authors_history, etc.
    //
    // Fields required by submissionToQueueItem(q):
    //   _id, question, status, source, isTrainingQuestion, priority, createdAt,
    //   details.state, details.district, details.crop
    // Additional fields needed by PaeValidationService.getPaeValidationQueueDetails():
    //   autoAllocatePaeValidationExpert
    const leanProjection = {
      _id: 1,
      question: 1,
      status: 1,
      source: 1,
      isTrainingQuestion: 1,
      priority: 1,
      createdAt: 1,
      'details.state': 1,
      'details.district': 1,
      'details.crop': 1,
      autoAllocatePaeValidationExpert: 1,
    };

    return this.QuestionCollection.find(filter as any, {
      projection: leanProjection,
    } as any)
      .sort({ createdAt: 1 })
      .toArray();
  }

  /**
   * Get paginated PAE validation queue data with TRUE server-side pagination.
   * 
   * Strategy:
   * 1. First get assigned question IDs from submissions (small query)
   * 2. Then use MongoDB $facet aggregation to:
   *    - Categorize questions into sections (waitingAuto, waitingManual, assigned)
   *    - Count per section
   *    - Paginate per section
   * 
   * This fetches ONLY the needed documents from MongoDB, not all ~40k questions.
   */
  async getPaeValidationQueuePaginated(params: {
    page?: number;
    limit?: number;
    section?: 'waitingAuto' | 'waitingManual' | 'assigned';
  }): Promise<{
    waitingAuto: { count: number; totalPages: number; items: IQuestion[] };
    waitingManual: { count: number; totalPages: number; items: IQuestion[] };
    assigned: { count: number; totalPages: number; items: IQuestion[] };
  }> {
    await this.init();

    const page = Math.max(1, params.page ?? 1);
    const limit = Math.min(Math.max(1, params.limit ?? 50), 100);
    const skip = (page - 1) * limit;

    // Step 1: Get assigned question IDs from submissions (lightweight query - just IDs)
    // This is necessary because "assigned" status comes from question_submissions collection
    const assignedIds = await this.getAssignedPaeValidationQuestionIds();
    console.log("Assigned ids@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@ ",assignedIds)
    console.log("Assigned ids@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@ length ",assignedIds.length)
    // Step 2: Build the base filter for questions with open PAE validation
    const baseFilter: Record<string, unknown> = {
      status: { $in: ['closed', 'dynamic_closed', 'duplicate_closed'] },
      paeValidation: { $ne: 'completed' },
    };

    // Lean projection - only fields needed for queue display
    const leanProjection = {
      _id: 1,
      question: 1,
      status: 1,
      source: 1,
      isTrainingQuestion: 1,
      priority: 1,
      createdAt: 1,
      'details.state': 1,
      'details.district': 1,
      'details.crop': 1,
      autoAllocatePaeValidationExpert: 1,
    };

    // Step 3: Use $facet for server-side categorization and pagination
    // This runs ONE query but handles all 3 sections efficiently
    const pipeline: object[] = [
      { $match: baseFilter },
      {
        $facet: {
          // waitingAuto: questions with autoAllocatePaeValidationExpert = true
          waitingAuto: [
            { $match: { autoAllocatePaeValidationExpert: true, paeValidation:"pending" } },
            { $count: 'total' },
          ],
          waitingAutoItems: [
            { $match: { autoAllocatePaeValidationExpert: true, paeValidation:"pending" } },
            { $sort: { createdAt: 1 } },
            { $skip: skip },
            { $limit: limit },
            { $project: leanProjection },
          ],
          // waitingManual: questions WITHOUT auto allocation (false, undefined, or missing)
          waitingManual: [
            { $match: { autoAllocatePaeValidationExpert: { $ne: true }, paeValidation: "pending" } },
            { $count: 'total' },
          ],
          waitingManualItems: [
            { $match: { autoAllocatePaeValidationExpert: { $ne: true }, paeValidation: "pending" } },
            { $sort: { createdAt: 1 } },
            { $skip: skip },
            { $limit: limit },
            { $project: leanProjection },
          ],
          // assigned: questions that have an active PAE validation review
          assigned: [
            { $match: { _id: { $in: assignedIds } } },
            { $count: 'total' },
          ],
          assignedItems: [
            { $match: { _id: { $in: assignedIds } } },
            { $sort: { createdAt: 1 } },
            { $skip: skip },
            { $limit: limit },
            { $project: leanProjection },
          ],
        },
      },
    ];

    console.log(`[PAE REPO] Executing paginated aggregation for page ${page}, limit ${limit}`);

    const [result] = await this.QuestionCollection.aggregate(pipeline as any, {
      allowDiskUse: true,
      // Note: Let MongoDB query planner choose the best index automatically
    }).toArray();

    // Extract and format results
    const waitingAutoCount = result?.waitingAuto?.[0]?.total ?? 0;
    const waitingManualCount = result?.waitingManual?.[0]?.total ?? 0;
    const assignedCount = result?.assigned?.[0]?.total ?? 0;

    return {
      waitingAuto: {
        count: waitingAutoCount,
        totalPages: Math.ceil(waitingAutoCount / limit),
        items: result?.waitingAutoItems ?? [],
      },
      waitingManual: {
        count: waitingManualCount,
        totalPages: Math.ceil(waitingManualCount / limit),
        items: result?.waitingManualItems ?? [],
      },
      assigned: {
        count: assignedCount,
        totalPages: Math.ceil(assignedCount / limit),
        items: result?.assignedItems ?? [],
      },
    };
  }

  /**
   * Helper: Get IDs of questions with active PAE validation reviews
   * This is a lightweight query - only returns _id field
   * Uses paeValidation array with paeFinishedAt = null (matching findOpenPaeValidationReviews logic)
   */
  private async getAssignedPaeValidationQuestionIds(): Promise<ObjectId[]> {
    await this.init();
    
    const submissions = await this.QuestionSubmissionCollection.aggregate([
      { $match: { paeValidation: { $elemMatch: { paeFinishedAt: null } } } },
      { $project: { questionId: 1 } },
    ]).toArray();
    return submissions
      .map((s) => s.questionId)
      .filter((id): id is ObjectId => id != null);
  }

  /**
   * Get count of available PAE experts
   */
  async getAvailablePaeExpertsCount(): Promise<number> {
    await this.init();

    return this.UsersCollection.countDocuments({
      role: 'pae_expert',
      isPaused: false,
      $expr: {
        $lt: [{ $size: { $ifNull: ['$assignedValidationQuestions', []] } }, 3],
      },
    });
  }

  /**
   * Update only the normalised_crop field of a question using MongoDB dot notation.
   * This avoids replacing the entire details object.
   */
  async updateNormalisedCrop(
    questionId: string,
    normalisedCrop: string,
  ): Promise<{ modifiedCount: number }> {
    await this.init();

    const result = await this.QuestionCollection.updateOne(
      { _id: new ObjectId(questionId) },
      { $set: { 'details.normalised_crop': normalisedCrop, updatedAt: new Date() } },
    );

    return { modifiedCount: result.modifiedCount };
  }

  /**
   * Find questions where details.normalised_crop matches a given crop name (case-insensitive).
   */
  async findQuestionsByNormalisedCrop(
    cropName: string,
    options?: { page?: number; limit?: number; search?: string },
  ): Promise<{
    questions: IQuestion[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  }> {
    await this.init();

    const escapeRegex = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const cropRegex = new RegExp(`^\\s*${escapeRegex(cropName.trim())}\\s*$`, 'i');

    const filter: any = { 'details.normalised_crop': cropRegex };

    if (options?.search && options.search.trim()) {
      const searchRegex = new RegExp(escapeRegex(options.search.trim()), 'i');
      filter.$or = [
        { question: searchRegex },
        { 'details.crop': searchRegex },
        { 'details.state': searchRegex },
        { 'details.district': searchRegex },
      ];
    }

    const page = Math.max(1, Number(options?.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(options?.limit) || 10));
    const skip = (page - 1) * limit;

    const [total, questions] = await Promise.all([
      this.QuestionCollection.countDocuments(filter),
      this.QuestionCollection.find(
        filter,
        {
          projection: {
            _id: 1,
            question: 1,
            'details.crop': 1,
            'details.normalised_crop': 1,
            'details.state': 1,
            'details.district': 1,
            status: 1,
            createdAt: 1,
          },
        },
      )
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .toArray(),
    ]);

    return {
      questions: questions.map((q) => ({
        ...q,
        _id: q._id ? q._id.toString() : String(q._id),
      })) as unknown as IQuestion[],
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  async countQuestionsByNormalisedCrop(cropName: string): Promise<number> {
    await this.init();
    const escapeRegex = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`^\\s*${escapeRegex(cropName.trim())}\\s*$`, 'i');
    return this.QuestionCollection.countDocuments({ 'details.normalised_crop': regex });
  }

  async reassignAllQuestionsByNormalisedCrop(
    fromCropName: string,
    toCropName: string,
  ): Promise<{ modifiedCount: number }> {
    await this.init();
    const escapeRegex = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`^\\s*${escapeRegex(fromCropName.trim())}\\s*$`, 'i');

    const result = await this.QuestionCollection.updateMany(
      { 'details.normalised_crop': regex },
      { $set: { 'details.normalised_crop': toCropName, updatedAt: new Date() } },
    );

    return { modifiedCount: result.modifiedCount };
  }

  /**
   * Bulk update details.normalised_crop for multiple questions by their IDs.
   */
  async updateQuestionsNormalisedCrop(
    questionIds: string[],
    normalisedCrop: string,
  ): Promise<{ modifiedCount: number }> {
    await this.init();

    if (!questionIds || questionIds.length === 0) {
      return { modifiedCount: 0 };
    }

    const objectIds = questionIds.map(id => new ObjectId(id));
    const result = await this.QuestionCollection.updateMany(
      { _id: { $in: objectIds } },
      { $set: { 'details.normalised_crop': normalisedCrop, updatedAt: new Date() } },
    );

    return { modifiedCount: result.modifiedCount };
  }

  async getUserActivityMetrics(
    userId: string,
    startDate: Date,
    endDate: Date,
    activeSessions?: Array<{ start: number; end: number }>,
  ): Promise<IUserActivityMetrics> {
    await this.init();
    const userObjectId = new ObjectId(userId);

    interface TimeInterval {
      start: number;
      end: number;
    }

    const getActiveOverlapIntervals = (
      startAt: Date | null | undefined,
      endAt: Date | null | undefined,
    ): TimeInterval[] => {
      if (!startAt || !endAt) return [];
      const taskStart = startAt.getTime();
      const taskEnd = endAt.getTime();
      if (taskEnd <= taskStart) return [];

      const intervals: TimeInterval[] = [];

      if (activeSessions && activeSessions.length > 0) {
        // Intersect task duration with user's active check-in sessions
        // Excludes overnight, off-shift, and idle pre-shift hours
        for (const s of activeSessions) {
          const overlapStart = Math.max(taskStart, s.start);
          const overlapEnd = Math.min(taskEnd, s.end);
          if (overlapEnd > overlapStart) {
            intervals.push({ start: overlapStart, end: overlapEnd });
          }
        }
      } else {
        // If no active session data is present, clamp to the report query window [startDate, endDate]
        const overlapStart = Math.max(taskStart, startDate.getTime());
        const overlapEnd = Math.min(taskEnd, endDate.getTime());
        if (overlapEnd > overlapStart) {
          intervals.push({ start: overlapStart, end: overlapEnd });
        }
      }

      return intervals;
    };

    const mergeIntervals = (intervals: TimeInterval[]): TimeInterval[] => {
      if (intervals.length === 0) return [];
      if (intervals.length === 1) return [{ ...intervals[0] }];

      const sorted = [...intervals].sort((a, b) => a.start - b.start);
      const merged: TimeInterval[] = [{ ...sorted[0] }];

      for (let i = 1; i < sorted.length; i++) {
        const prev = merged[merged.length - 1];
        const curr = sorted[i];

        if (curr.start <= prev.end) {
          prev.end = Math.max(prev.end, curr.end);
        } else {
          merged.push({ ...curr });
        }
      }

      return merged;
    };

    const subtractIntervals = (
      base: TimeInterval[],
      toRemove: TimeInterval[],
    ): TimeInterval[] => {
      if (base.length === 0) return [];
      if (toRemove.length === 0) return mergeIntervals(base);

      const mergedBase = mergeIntervals(base);
      const mergedRemove = mergeIntervals(toRemove);

      let currentPieces = [...mergedBase];

      for (const r of mergedRemove) {
        const nextPieces: TimeInterval[] = [];
        for (const piece of currentPieces) {
          if (r.end <= piece.start || r.start >= piece.end) {
            nextPieces.push(piece);
          } else {
            if (r.start > piece.start) {
              nextPieces.push({ start: piece.start, end: Math.min(piece.end, r.start) });
            }
            if (r.end < piece.end) {
              nextPieces.push({ start: Math.max(piece.start, r.end), end: piece.end });
            }
          }
        }
        currentPieces = nextPieces;
      }

      return currentPieces;
    };

    const sumIntervals = (intervals: TimeInterval[]): number => {
      return intervals.reduce((total, interval) => total + (interval.end - interval.start), 0);
    };

    const mergeAndSumIntervals = (intervals: TimeInterval[]): number => {
      return sumIntervals(mergeIntervals(intervals));
    };

    let authoredCount = 0;
    const authoringIntervals: TimeInterval[] = [];
    let reviewedCount = 0;
    const reviewingIntervals: TimeInterval[] = [];
    const revCounts: number[] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    let gdbPushedCount = 0;

    // 1. Authoring: find submissions where author (history[0]) is this user and created within range
    const authoredSubmissions = await this.QuestionSubmissionCollection.find({
      'history.0.updatedBy': userObjectId,
      'history.0.createdAt': { $gte: startDate, $lte: endDate },
    }).toArray();

    if (authoredSubmissions.length > 0) {
      const qIds = authoredSubmissions
        .map((s) => s.questionId)
        .filter((id): id is ObjectId => id != null);

      const questions =
        qIds.length > 0
          ? await this.QuestionCollection.find({ _id: { $in: qIds } }).toArray()
          : [];

      const qMap = new Map<string, IQuestion>();
      for (const q of questions) {
        if (q._id) qMap.set(q._id.toString(), q);
      }

      for (const sub of authoredSubmissions) {
        const history = (sub as any).history || [];
        if (history.length > 0 && history[0].updatedBy?.toString() === userId) {
          const authorCompletedAt = new Date(history[0].createdAt);
          authoredCount++;

          const question = sub.questionId
            ? qMap.get(sub.questionId.toString())
            : undefined;
          const allocStart = question?.firstAllocationAt
            ? new Date(question.firstAllocationAt)
            : authorCompletedAt;
          authoringIntervals.push(...getActiveOverlapIntervals(allocStart, authorCompletedAt));

          if (
            question &&
            (question.status === 'closed' ||
              question.closedAt ||
              (question as any).isClosed)
          ) {
            gdbPushedCount++;
          }
        }
      }
    }

    // 2. Reviewing: find submissions where user acted as reviewer with a reviewId
    const reviewingSubmissions = await this.QuestionSubmissionCollection.find({
      history: {
        $elemMatch: {
          updatedBy: userObjectId,
          reviewId: { $ne: null },
        },
      },
    }).toArray();

    if (reviewingSubmissions.length > 0) {
      const reviewIds: ObjectId[] = [];
      for (const sub of reviewingSubmissions) {
        const history = (sub as any).history || [];
        for (let i = 1; i < history.length; i++) {
          const h = history[i];
          if (h.updatedBy?.toString() === userId && h.reviewId) {
            const rId =
              typeof h.reviewId === 'string'
                ? new ObjectId(h.reviewId)
                : h.reviewId;
            reviewIds.push(rId);
          }
        }
      }

      if (reviewIds.length > 0) {
        const reviews = await this.ReviewCollection.find({
          _id: { $in: reviewIds },
          createdAt: { $gte: startDate, $lte: endDate },
        }).toArray();

        const reviewMap = new Map<string, IReview>();
        for (const r of reviews) {
          if (r._id) reviewMap.set(r._id.toString(), r);
        }

        for (const sub of reviewingSubmissions) {
          const history = (sub as any).history || [];
          for (let i = 1; i < history.length; i++) {
            const h = history[i];
            if (h.updatedBy?.toString() === userId && h.reviewId) {
              const rIdStr = h.reviewId.toString();
              const review = reviewMap.get(rIdStr);
              if (!review || !review.createdAt) continue;

              const reviewCompletedAt = new Date(review.createdAt);
              reviewedCount++;
              if (i >= 1 && i <= 9) {
                revCounts[i]++;
              }

              const assignedAt = new Date(h.createdAt);
              reviewingIntervals.push(...getActiveOverlapIntervals(assignedAt, reviewCompletedAt));
            }
          }
        }
      }
    }

    // 3. Moderating: questions completed in date range
    let moderatedCount = 0;
    const moderatingIntervals: TimeInterval[] = [];

    const moderatedQuestions = await this.QuestionCollection.find({
      moderatorId: userObjectId,
      moderatorAssignedAt: { $ne: null },
      $or: [
        { closedAt: { $gte: startDate, $lte: endDate } },
        { passedAt: { $gte: startDate, $lte: endDate } },
        {
          status: { $in: ['closed', 'pass'] },
          updatedAt: { $gte: startDate, $lte: endDate },
        },
      ],
    }).toArray();

    for (const q of moderatedQuestions) {
      const endAt = q.closedAt
        ? new Date(q.closedAt)
        : q.passedAt
          ? new Date(q.passedAt)
          : q.updatedAt
            ? new Date(q.updatedAt)
            : null;
      if (endAt && endAt >= startDate && endAt <= endDate) {
        moderatedCount++;
        const startAt = new Date(q.moderatorAssignedAt!);
        moderatingIntervals.push(...getActiveOverlapIntervals(startAt, endAt));
      }
    }

    // 4. Auditing: questions finished in date range
    let auditedCount = 0;
    const auditingIntervals: TimeInterval[] = [];

    const auditedQuestions = await this.QuestionCollection.find({
      auditorId: userObjectId,
      auditorFinishedAt: { $gte: startDate, $lte: endDate },
    }).toArray();

    for (const q of auditedQuestions) {
      const endAt = new Date((q as any).auditorFinishedAt);
      auditedCount++;
      const startAt = (q as any).auditorAssignedAt
        ? new Date((q as any).auditorAssignedAt)
        : null;
      if (startAt) {
        auditingIntervals.push(...getActiveOverlapIntervals(startAt, endAt));
      }
    }

    // 5. Gatekeeping: questions finished in date range
    let gatekeepedCount = 0;
    const gatekeepingIntervals: TimeInterval[] = [];

    const gatekeepedQuestions = await this.QuestionCollection.find({
      gateKeeperId: userObjectId,
      gateKeeperFinishedAt: { $gte: startDate, $lte: endDate },
    }).toArray();

    for (const q of gatekeepedQuestions) {
      const endAt = new Date((q as any).gateKeeperFinishedAt);
      gatekeepedCount++;
      const startAt = (q as any).gateKeeperAssignedAt
        ? new Date((q as any).gateKeeperAssignedAt)
        : null;
      if (startAt) {
        gatekeepingIntervals.push(...getActiveOverlapIntervals(startAt, endAt));
      }
    }

    // 6. Rerouting: reroute entries where the moderator (reroutedBy) performed the reroute in date range
    let reroutedCount = 0;
    const reroutingIntervals: TimeInterval[] = [];

    const rerouteDocs = await this.ReRouteCollection.find({
      reroutes: {
        $elemMatch: {
          reroutedBy: { $in: [userObjectId, userId] },
          reroutedAt: { $gte: startDate, $lte: endDate },
        },
      },
    }).toArray();

    const rerouteQuestionIds = rerouteDocs
      .map((d: any) => d.questionId)
      .filter((id: any) => id && ObjectId.isValid(id))
      .map((id: any) => (id instanceof ObjectId ? id : new ObjectId(id)));

    const rerouteQuestions = rerouteQuestionIds.length > 0
      ? await this.QuestionCollection.find({ _id: { $in: rerouteQuestionIds } }).toArray()
      : [];
    const rerouteQuestionMap = new Map(rerouteQuestions.map((q: any) => [q._id.toString(), q]));

    for (const doc of rerouteDocs) {
      const reroutes: any[] = (doc as any).reroutes || [];
      const q = doc.questionId ? rerouteQuestionMap.get(doc.questionId.toString()) : null;

      for (const r of reroutes) {
        const reroutedBy = typeof r.reroutedBy === 'string' ? r.reroutedBy : r.reroutedBy?.toString();
        const reroutedAt = r.reroutedAt ? new Date(r.reroutedAt) : null;
        if (reroutedBy === userId && reroutedAt && reroutedAt >= startDate && reroutedAt <= endDate) {
          reroutedCount++;

          // Moderator handling duration: from when the moderator was assigned to when they rerouted
          const assignedAt = q?.moderatorAssignedAt ? new Date(q.moderatorAssignedAt) : null;
          const startAt = assignedAt && assignedAt <= reroutedAt
            ? assignedAt
            : doc.createdAt
              ? new Date(doc.createdAt)
              : reroutedAt;

          if (startAt && reroutedAt && reroutedAt > startAt) {
            reroutingIntervals.push(...getActiveOverlapIntervals(startAt, reroutedAt));
          }
        }
      }
    }

    // 7. Expert Rerouting: reroute entries where the expert (reroutedTo) completed a rerouted question review in date range
    let expertReroutedCount = 0;
    const expertReroutingIntervals: TimeInterval[] = [];

    const expertRerouteDocs = await this.ReRouteCollection.find({
      reroutes: {
        $elemMatch: {
          reroutedTo: { $in: [userObjectId, userId] },
          status: { $ne: 'pending' },
          updatedAt: { $gte: startDate, $lte: endDate },
        },
      },
    }).toArray();

    for (const doc of expertRerouteDocs) {
      const reroutes: any[] = (doc as any).reroutes || [];
      for (const r of reroutes) {
        const reroutedTo = typeof r.reroutedTo === 'string' ? r.reroutedTo : r.reroutedTo?.toString();
        if (reroutedTo !== userId) continue;

        const reroutedAt = r.reroutedAt ? new Date(r.reroutedAt) : null;
        const updatedAt = r.updatedAt ? new Date(r.updatedAt) : null;

        // An expert's review is an action completed by the expert
        if (r.status !== 'pending' && updatedAt && updatedAt >= startDate && updatedAt <= endDate) {
          expertReroutedCount++;
          const startAt = reroutedAt && reroutedAt <= updatedAt ? reroutedAt : updatedAt;
          const endAt = updatedAt;
          if (startAt && endAt && endAt > startAt) {
            expertReroutingIntervals.push(...getActiveOverlapIntervals(startAt, endAt));
          }
        }
      }
    }

    // 8. Hold Questions: questions placed on hold by this user in date range
    let heldCount = 0;
    const holdIntervals: TimeInterval[] = [];

    try {
      const auditCollection =
        await this.db.getCollection<any>('auditTrails');
      const holdAudits = await auditCollection
        .find({
          action: 'QUESTION_HOLD',
          $or: [
            { 'actor.id': userObjectId },
            { 'actor.id': userId },
          ],
          createdAt: { $gte: startDate, $lte: endDate },
        })
        .toArray();

      if (holdAudits.length > 0) {
        const qIdSet = new Set<string>();
        for (const a of holdAudits) {
          const qId = a.context?.questionId?.toString();
          if (qId && ObjectId.isValid(qId)) {
            qIdSet.add(qId);
          }
        }

        const heldQuestions =
          qIdSet.size > 0
            ? await this.QuestionCollection.find({
                _id: { $in: Array.from(qIdSet).map((id) => new ObjectId(id)) },
              }).toArray()
            : [];

        const heldQMap = new Map<string, IQuestion>();
        for (const q of heldQuestions) {
          if (q._id) heldQMap.set(q._id.toString(), q);
        }

        for (const a of holdAudits) {
          heldCount++;
          const qIdStr = a.context?.questionId?.toString();
          const q = qIdStr ? heldQMap.get(qIdStr) : undefined;
          if (q && a.createdAt) {
            const assignedAt =
              q.gateKeeperId?.toString() === userId && q.gateKeeperAssignedAt
                ? q.gateKeeperAssignedAt
                : q.moderatorId?.toString() === userId && q.moderatorAssignedAt
                  ? q.moderatorAssignedAt
                  : q.auditorId?.toString() === userId && q.auditorAssignedAt
                    ? q.auditorAssignedAt
                    : (q.moderatorAssignedAt || q.gateKeeperAssignedAt || q.auditorAssignedAt);

            if (assignedAt) {
              holdIntervals.push(...getActiveOverlapIntervals(new Date(assignedAt), new Date(a.createdAt)));
            }
          }
        }
      }
    } catch (err: any) {
      console.error('[getUserActivityMetrics] Failed to fetch hold metrics:', err?.message);
    }

    // 1. Clean and merge hold intervals first
    const cleanHoldIntervals = mergeIntervals(holdIntervals);
    const totalHoldingMs = sumIntervals(cleanHoldIntervals);

    // 2. Clean and merge primary role intervals, deducting hold intervals so time spent
    // reviewing a question to place it on hold is not double-counted as completed work
    const cleanGatekeepingIntervals = subtractIntervals(mergeIntervals(gatekeepingIntervals), cleanHoldIntervals);
    const cleanAuditingIntervals = subtractIntervals(mergeIntervals(auditingIntervals), cleanHoldIntervals);
    const cleanModeratingIntervals = subtractIntervals(mergeIntervals(moderatingIntervals), cleanHoldIntervals);
    const cleanAuthoringIntervals = subtractIntervals(mergeIntervals(authoringIntervals), cleanHoldIntervals);

    // 3. Deduct prior overlapping activities from secondary / reroute intervals so no time is double-counted:
    // - Moderator Rerouting: deduct moderating and hold intervals
    const cleanReroutingIntervals = subtractIntervals(mergeIntervals(reroutingIntervals), [
      ...cleanModeratingIntervals,
      ...cleanHoldIntervals,
    ]);

    // - Reviewing: deduct authoring and hold intervals
    const cleanReviewingIntervals = subtractIntervals(mergeIntervals(reviewingIntervals), [
      ...cleanAuthoringIntervals,
      ...cleanHoldIntervals,
    ]);

    // - Expert Rerouting: deduct authoring, reviewing, and hold intervals
    const cleanExpertReroutingIntervals = subtractIntervals(mergeIntervals(expertReroutingIntervals), [
      ...cleanAuthoringIntervals,
      ...cleanReviewingIntervals,
      ...cleanHoldIntervals,
    ]);

    const totalAuthoringMs = sumIntervals(cleanAuthoringIntervals);
    const totalReviewingMs = sumIntervals(cleanReviewingIntervals);
    const totalModeratingMs = sumIntervals(cleanModeratingIntervals);
    const totalAuditingMs = sumIntervals(cleanAuditingIntervals);
    const totalGatekeepingMs = sumIntervals(cleanGatekeepingIntervals);
    const totalReroutingMs = sumIntervals(cleanReroutingIntervals);
    const totalExpertReroutingMs = sumIntervals(cleanExpertReroutingIntervals);

    return {
      authoredCount,
      totalAuthoringMs,
      reviewedCount,
      totalReviewingMs,
      revCounts,
      moderatedCount,
      totalModeratingMs,
      auditedCount,
      totalAuditingMs,
      gatekeepedCount,
      totalGatekeepingMs,
      gdbPushedCount,
      reroutedCount,
      totalReroutingMs,
      expertReroutedCount,
      totalExpertReroutingMs,
      heldCount,
      totalHoldingMs,
    };
  }

  /**
   * Find all questions where details.state matches the given state name.
   * Uses streaming cursor for memory efficiency with large datasets.
   */
  async findByDetailsState(state: string): Promise<IQuestion[]> {
    await this.init();
    const escapeRegex = (v: string) =>
      v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    
    const filter: any = {
      'details.state': { $regex: `^${escapeRegex(state)}$`, $options: 'i' },
    };

    const cursor = this.QuestionCollection.find(filter)
      .project({
        _id: 1,
        question: 1,
        text: 1,
        details: 1,
        status: 1,
        priority: 1,
        source: 1,
        createdAt: 1,
        updatedAt: 1,
      })
      .sort({ createdAt: -1 });

    const results: IQuestion[] = [];
    for await (const doc of cursor) {
      results.push(doc as unknown as IQuestion);
    }
    return results;
  }

  /**
   * Count questions where details.state matches the given state name.
   */
  async countByDetailsState(state: string): Promise<number> {
    await this.init();
    
    const escapeRegex = (v: string) =>
      v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    
    const filter: any = {
      'details.state': { $regex: `^${escapeRegex(state)}$`, $options: 'i' },
    };

    return this.QuestionCollection.countDocuments(filter);
  }
}
