import 'reflect-metadata';
import { inject, injectable } from 'inversify';
import { ClientSession } from 'mongodb';
import { BaseService, MongoDatabase } from '#root/shared/index.js';
import { GLOBAL_TYPES } from '#root/types.js';
import { CORE_TYPES } from '#root/modules/core/types.js';
import { appConfig } from '#root/config/app.js';
import {
  IAnswer,
  IQuestionMetrics,
  QuestionStatus,
  SourceItem,
} from '#root/shared/interfaces/models.js';
import {
  BadRequestError,
  InternalServerError,
  NotFoundError,
} from 'routing-controllers';
import { IAnswerRepository, ClosedAnswerFilters } from '#root/shared/database/interfaces/IAnswerRepository.js';
import { IQuestionRepository } from '#root/shared/database/interfaces/IQuestionRepository.js';
import { AiService, ChemicalDetectionResponse } from '#root/modules/ai/services/AiService.js';
import {
  FetchAiInitialAnswerBody,
  ReviewAnswerBody,
  SubmissionResponse,
  UpdateAnswerBody,
} from '../classes/validators/AnswerValidator.js';
import { IAnswerService } from '../interfaces/IAnswerService.js';
import { PreferenceDto } from '#root/modules/user/validators/UserValidators.js';
import { DEFAULT_AUTO_ALLOCATE_EXPERTS_COUNT } from '#root/shared/constants/general.js';
import { th } from '@faker-js/faker';
import { triggerWebhook } from '../utils/triggerWebhook.js';
import { threadId } from 'worker_threads';
import type { AssignmentEngineService } from '#root/modules/question/services/AssignmentEngineService.js';

@injectable()
export class AnswerService extends BaseService implements IAnswerService {
  constructor(
    @inject(CORE_TYPES.AIService)
    private readonly aiService: AiService,

    @inject(GLOBAL_TYPES.AnswerRepository)
    private readonly answerRepo: IAnswerRepository,

    @inject(GLOBAL_TYPES.QuestionRepository)
    private readonly questionRepo: IQuestionRepository,

    @inject(GLOBAL_TYPES.Database)
    private readonly mongoDatabase: MongoDatabase,

    @inject(GLOBAL_TYPES.AnswerReviewService)
    private readonly answerReviewService: IAnswerReviewService,

    @inject(GLOBAL_TYPES.AnswerApprovalService)
    private readonly answerApprovalService: IAnswerApprovalService,

    @inject(GLOBAL_TYPES.AnswerSubmissionService)
    private readonly answerSubmissionService: IAnswerSubmissionService,

    @inject(GLOBAL_TYPES.AnswerAiService)
    private readonly answerAiService: IAnswerAiService,

    @inject(GLOBAL_TYPES.Database)
    private readonly mongoDatabase: MongoDatabase,

    @inject(CORE_TYPES.AssignmentEngineService)
    private readonly assignmentEngine: AssignmentEngineService,
  ) {
    super(mongoDatabase);
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // CORE ANSWER CRUD
  // ─────────────────────────────────────────────────────────────────────────────

  async addAnswer(
    questionId: string,
    authorId: string,
    answer: string,
    sources: SourceItem[],
    session?: ClientSession,
    status?: string,
    remarks?: string,
    type?: string,
  ): Promise<{ insertedId: string; isFinalAnswer: boolean }> {
    const execute = async (activeSession: ClientSession) => {
      const question = await this.questionRepo.getById(
        questionId,
        activeSession,
      );
      if (!question) {
        throw new BadRequestError(`Question with ID ${questionId} not found`);
      }

      if (question.status === 'closed') {
        throw new BadRequestError(`Question is already closed`);
      }

      const isAlreadyResponded = await this.answerRepo.getByAuthorId(
        authorId,
        questionId,
        activeSession,
      );
      if (isAlreadyResponded && !type) {
        throw new BadRequestError('You’ve already submitted an answer!');
      }

      const isFinalAnswer = false;
      const metrics: IQuestionMetrics | null = null;

      const updatedAnswerCount = question.totalAnswersCount + 1;

      let textEmbedding: number[] = [];
      const ENABLE_AI_SERVER = appConfig.ENABLE_AI_SERVER;

      if (ENABLE_AI_SERVER) {
        const { embedding } = await this.aiService.getEmbedding(answer);
        textEmbedding = embedding;
      }

      const { insertedId } = await this.answerRepo.addAnswer(
        questionId,
        authorId,
        answer,
        sources,
        textEmbedding,
        isFinalAnswer,
        updatedAnswerCount,
        activeSession,
        status,
        remarks,
        type,
      );

      await this.questionRepo.updateQuestion(
        questionId,
        {
          totalAnswersCount: updatedAnswerCount,
          metrics,
        },
        activeSession,
      );

      return { insertedId, isFinalAnswer };
    };

    if (session) {
      return execute(session);
    }

    return this._withTransaction(async (newSession: ClientSession) =>
      execute(newSession),
    );
  }

  async getAnswerById(answerId: string): Promise<IAnswer> {
    return await this.answerRepo.getById(answerId);
  }

  async deleteAnswer(
    questionId: string,
    answerId: string,
  ): Promise<{ deletedCount: number }> {
    return this._withTransaction(async (session: ClientSession) => {
      const answer = await this.answerRepo.getById(answerId);
      if (!answer) {
        throw new BadRequestError(`Answer with ID ${answerId} not found`);
      }
      const question = await this.questionRepo.getById(questionId);

      if (!question) {
        throw new BadRequestError(`Question with ID ${questionId} not found`);
      }
      const updatedAnswerCount = question.totalAnswersCount - 1;

      const isFinalAnswer = answer.isFinalAnswer;

      await this.questionRepo.updateQuestion(
        questionId,
        {
          totalAnswersCount: updatedAnswerCount,
          status: isFinalAnswer ? 'open' : 'closed',
          ...(!isFinalAnswer && {
            paeValidation: 'pending',
            autoAllocatePaeValidationExpert: true,
          }),
        },
        session,
      );

      return this.answerRepo.deleteAnswer(answerId, session);
    });
  }

  async incrementApprovalCount(
    answerId: string,
    session?: ClientSession,
  ): Promise<number> {
    const answer = await this.answerRepo.getById(answerId);
    if (!answer) {
      throw new NotFoundError(
        `Failed to find answer while trying increment approvalcount!`,
      );
    }
    return await this.answerRepo.incrementApprovalCount(answerId, session);
  }

  async getClosedAnswers(
    page: number,
    limit: number,
    search?: string,
    filters?: ClosedAnswerFilters,
  ): Promise<{answers: any[]; totalAnswers: number}> {
    return await this.answerRepo.getClosedAnswers(page, limit, search, filters);
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // DELEGATED METHODS — REVIEW
  // ─────────────────────────────────────────────────────────────────────────────

  async reviewAnswer(
    userId: string,
    body: ReviewAnswerBody,
  ): Promise<{ message: string }> {
    return this.answerReviewService.reviewAnswer(userId, body);
  }

  async reRouteReviewAnswer(
    userId: string,
    body: ReviewAnswerBody,
  ): Promise<{ message: string }> {
    return this.answerReviewService.reRouteReviewAnswer(userId, body);
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // DELEGATED METHODS — APPROVAL & CONFIRM
  // ─────────────────────────────────────────────────────────────────────────────

  async approveAnswer(
    userId: string,
    updates: UpdateAnswerBody,
  ): Promise<{ modifiedCount: number } | { insertedId: string }> {
    return this.answerApprovalService.approveAnswer(userId, updates);
  }

  async approveLLMAnswer(
    userId: string,
    updates: UpdateAnswerBody,
  ): Promise<{ modifiedCount: number }> {
    return this.answerApprovalService.approveLLMAnswer(userId, updates);
  }

  async confirmDuplicate(
    userId: string,
    questionId: string,
  ): Promise<{ status: QuestionStatus; closed: boolean }> {
    return this.answerApprovalService.confirmDuplicate(userId, questionId);
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // DELEGATED METHODS — SUBMISSIONS & HISTORY
  // ─────────────────────────────────────────────────────────────────────────────

  async getSubmissions(
    userId: string,
    page: number,
    limit: number,
    dateRange?: { from: string | undefined; to: string | undefined },
    selectedHistoryId?: string | undefined,
    expertId?: string | undefined,
  ): Promise<SubmissionResponse[]> {
    return this.answerSubmissionService.getSubmissions(
      userId,
      page,
      limit,
      dateRange,
      selectedHistoryId,
      expertId,
    );
  }

  async getFinalAnswerQuestions(
    userId: string,
    currentUserId: string,
    date: string,
    status: string,
  ): Promise<{
    finalizedSubmissions: any[];
  }> {
    return this.answerSubmissionService.getFinalAnswerQuestions(
      userId,
      currentUserId,
      date,
      status,
    );
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // DELEGATED METHODS — AI & FAQ
  // ─────────────────────────────────────────────────────────────────────────────

      // Block approval only if the crop genuinely isn't registered. If normalised_crop
      // is missing but the raw crop now exists in the crop master (e.g. registered in
      // Agri Tech Management after the question was created, or missed by the backfill),
      // this resolves and persists it so approval isn't blocked unnecessarily.
      const normalisedCrop = await this.questionService.ensureNormalisedCrop(
        questionId,
        session,
      );
      if (!normalisedCrop) {
        throw new BadRequestError(
          `This question does not have a normalised crop. Please add the respective crop from the Agri Tech Management section before approving this answer.`,
        );
      }

      const submission = await this.questionSubmissionRepo.getByQuestionId(
        questionId,
        session,
      );

      const user = await this.userRepo.findById(userId, session);

      if (!user || user.role === 'expert') {
        throw new UnauthorizedError(
          "You don't have permission to approve an answer!",
        );
      }

      const ENABLE_AI_SERVER = appConfig.ENABLE_AI_SERVER;

      const text = `Question: ${question.question}

answer: ${updates.answer}`;

      const generateEmbedding = async (value: string) => {
        if (appConfig.isDevelopment) {
          return [];
        }
        //  if (!ENABLE_AI_SERVER) throw new InternalServerError('AI server is not enabled');

        const { embedding } = await this.aiService.getEmbedding(value);

        return embedding;
      };

      // EDIT-FINAL-ANSWER FLOW
      // Allow admin/moderator to edit an already-finalized answer on a closed question.
      // Updates only answer/sources/embedding; preserves approvedBy/isFinalAnswer/status.
      if (question.status === 'closed' && updates.answerId) {
        const existing = await this.answerRepo.getById(updates.answerId, session);
        if (!existing) {
          throw new BadRequestError(`Answer with ID ${updates.answerId} not found`);
        }
        if (!existing.isFinalAnswer) {
          throw new BadRequestError(
            `Can't edit this answer: ${updates.answerId}. It is not the final answer for a closed question.`,
          );
        }

        const editEmbedding = await generateEmbedding(text);

        // Keep the question's `text` + `embedding` in sync with the edited
        // answer so search / semantic lookups don't go stale.
        await this.questionRepo.updateQuestion(
          question._id.toString(),
          {
            text,
            embedding: editEmbedding,
          },
          session,
          true,
        );

        const editResult = await this.answerRepo.updateAnswer(
          updates.answerId,
          {
            answer: updates.answer,
            sources: updates.sources,
            embedding: editEmbedding,
          },
          session,
        );

        // NOTE: Re-firing the WhatsApp / Ajrasakha webhook on edit is disabled
        // for now — undecided whether the farmer should be re-notified when a
        // moderator edits an already-delivered final answer. Re-enable by
        // un-commenting the block below if/when that decision is made.
        //
        // const editAuthor = await this.userRepo.findById(
        //   existing.authorId.toString(),
        //   session,
        // );
        // const editWebhookPayload = {
        //   question_id: question._id.toString(),
        //   status: 'closed',
        //   answer: updates.answer ?? '',
        //   author:
        //     `${editAuthor?.firstName ?? ''} ${editAuthor?.lastName ?? ''}`.trim() ||
        //     'Expert',
        //   sources: updates.sources ?? [],
        // };
        //
        // if (question.source === 'WHATSAPP') {
        //   try {
        //     await triggerWebhook(
        //       appConfig.WA_WEBHOOK_API_URL,
        //       appConfig.WA_WEBHOOK_API_KEY,
        //       editWebhookPayload,
        //       'WhatsApp',
        //     );
        //   } catch (err) {
        //     console.log('Error occurred while notifying customer on edit (WHATSAPP):', err);
        //   }
        // }
        //
        // if (question.source === 'AJRASAKHA') {
        //   try {
        //     await triggerWebhook(
        //       appConfig.WEB_WEBHOOK_API_URL,
        //       appConfig.WEB_WEBHOOK_API_KEY,
        //       {
        //         ...editWebhookPayload,
        //         question: question.question,
        //         messageId: question.messageId,
        //       },
        //       'Browser',
        //     );
        //   } catch (err) {
        //     console.log('Error occurred while notifying customer on edit (AJRASAKHA):', err);
        //   }
        // }

        return editResult;
      }

      let answerId = updates.answerId;

      // Dynamic questions (raised via the chatbot, routed to the Auditor and closed
      // through "Notify User") close as `dynamic_closed` rather than `closed`, so they
      // stay distinguishable downstream. The customer webhook carries the same status.
      // `tag === 'static_dynamic'` questions are also closed this way.
      const isDynamicClose =
        question.status === 'dynamic' ||
        question.tag === 'static_dynamic' ||
        (question.status === 'auditor_review' &&
          question.auditorReviewType === 'dynamic');
      // Duplicate questions finalised via the Auditor "Notify User" flow close as
      // `duplicate_closed` (same handling as dynamic's `dynamic_closed`). The customer
      // webhook carries this status too (via notifyCustomerOnClose(..., closeStatus)).
      const isDuplicateClose =
        question.status === 'duplicate' ||
        (question.status === 'auditor_review' &&
          question.auditorReviewType === 'duplicate');
      const closeStatus: QuestionStatus = isDuplicateClose
        ? 'duplicate_closed'
        : isDynamicClose
          ? 'dynamic_closed'
          : 'closed';

      // DUPLICATE / DYNAMIC QUESTION FLOW
      // Create final approved answer directly from LLM answer
      if (
        question.status === 'duplicate' ||
        ((question.status === 'auditor_review' ||
          question.status === 'dynamic') &&
          !answerId)
      ) {
        const [answerEmbedding, questionEmbedding] = await Promise.all([
          generateEmbedding(text),
          generateEmbedding(text),
        ]);

        const answer = await this.answerRepo.addAnswer(
          questionId,
          userId,
          updates.answer,
          updates.sources,
          answerEmbedding,
          true, // isFinalAnswer
          1, // answerIteration
          session,
          'approved',
          isDynamicClose
            ? 'LLM generated answer approved as final answer by auditor since the question is dynamic'
            : 'LLM generated answer approved as final answer by moderator .',
          undefined,
        );

        answerId = answer.insertedId.toString();

        await this.questionRepo.updateQuestion(
          questionId,
          {
            text,
            embedding: questionEmbedding,
            status: closeStatus,
            closedAt: new Date(),
          },
          session,
          true,
        );
      } else {
        // NORMAL APPROVAL FLOW
        if (!submission) {
          throw new NotFoundError(
            `Submission details for question ID ${questionId} not found`,
          );
        }

        if (
          question.status !== 'in-review' &&
          question.status !== 'pae_submitted'
        ) {
          throw new BadRequestError(
            `Can't approve this answer: ${answerId}, currently question is not in review or pae submitted!`,
          );
        }
      }

      if (!answerId) {
        throw new BadRequestError('Answer ID not found');
      }

      const answer = await this.answerRepo.getById(answerId, session);

      if (!answer) {
        throw new BadRequestError(`Answer with ID ${answerId} not found`);
      }

      const authorId = answer.authorId.toString();

      const author = await this.userRepo.findById(authorId, session);

      // UPDATE AUTHOR INCENTIVE
      // If the question status id duplicate then this incentive update will be done for moderator since the answer will be directly added from LLM answer and approved as final answer by moderator. In other cases the incentive update will be done for expert who created the answer.
      await this.userRepo.updatePenaltyAndIncentive(
        authorId,
        'incentive',
        session,
      );

      // CLOSE QUESTION. For normal questions keep moderatorId on the question for
      // historical reference and only clear the moderator's user-document entry.
      // For DUPLICATE questions, clear the moderator details from the question too.
      const isDuplicateApproval = question.status === 'duplicate';
      const questionEmbedding = await generateEmbedding(text);

      await this.questionRepo.updateQuestion(
        questionId,
        {
          text,
          embedding: questionEmbedding,
          status: closeStatus,
          closedAt: new Date(),
        },
        session,
        true,
      );

      // Pull this question from whichever moderator holds it so the cron sees them as
      // available again. Keyed by questionId, so a malformed/missing moderatorId can't
      // leave an orphan entry behind.
      try {
        await this.userRepo.removeAssignedQuestionFromAllModerators(questionId, session);
      } catch (err: any) {
        console.error('[ModeratorQueue] Failed to clear question from moderators:', err?.message);
      }

      // Free the expert's assignment slot now that the question is closed
      try {
        const assignedExpertId = answer.authorId?.toString();
        if (assignedExpertId) {
          await this.assignmentEngine.handleCompletion(questionId, assignedExpertId);
        }
      } catch (err: any) {
        console.error('[AnswerService] Failed to free assignment slot:', err?.message);
      }

      // UPDATE ANSWER
      const answerEmbedding = await generateEmbedding(text);

      const payload: Partial<IAnswer> = {
        answer: updates.answer,
        sources: updates.sources,
        approvedBy: new ObjectId(userId),
        embedding: answerEmbedding,
        isFinalAnswer: true,
        status: 'approved',
      };

      const result = await this.answerRepo.updateAnswer(
        answerId,
        payload,
        session,
      );

      // Author display name reused for the parent + every replicated child notification.
      const authorName =
        `${author?.firstName ?? ''} ${author?.lastName ?? ''}`.trim() || 'Expert';
      //  WEBHOOK HANDLERS
      const webhookPayload = {
        question_id: questionId,
        status: isDuplicateApproval ? 'duplicate_closed' : (question?.tag === 'static_dynamic' ? 'dynamic_closed' : 'closed'),
        answer: updates.answer ?? '',
        author:
          `${author?.firstName ?? ''} ${author?.lastName ?? ''}`.trim() ||
          'Expert',
        sources: updates.sources ?? [],
      };

      // ── Propagate the close to confirmed-duplicate children ───────────────────
      // Any question a gate keeper has confirmed as a duplicate of this one
      // (referenceQuestionId === this question, status 'duplicate_confirmed') is closed
      // too: the same final answer is replicated onto it and it's stamped closedBy
      // 'System'. Unconfirmed 'queue_duplicate' children are left in the gate-keeper
      // queue until a gate keeper acts on them.
      try {
        const childQuestions = await this.questionRepo.findByReferenceQuestionId(
          questionId,
          'duplicate_confirmed',
          session,
        );
        for (const child of childQuestions) {
          const childId = child._id!.toString();
          // Replicate the parent's final answer onto the child. The same actor is
          // recorded as both author and approver (the question is system-closed).
          await this.answerRepo.addAnswer(
            childId,
            userId,
            updates.answer ?? '',
            updates.sources ?? [],
            answerEmbedding,
            true, // isFinalAnswer
            1, // answerIteration
            session,
            'approved',
            'Answer replicated from the parent question on close',
            undefined, // type
            userId, // approvedBy — same id as author
          );
          // Close the child question, marking it system-closed.
          await this.questionRepo.updateQuestion(
            childId,
            { status: 'closed', closedAt: new Date(), closedBy: 'System' },
            session,
          );
          // Free any moderator holding the child.
          await this.userRepo
            .removeAssignedQuestionFromAllModerators(childId, session)
            .catch((e: any) =>
              console.error(`[approveAnswer] Failed to clear moderators for child ${childId}:`, e?.message),
            );

          // Notify the child question's customer as well — it was closed with the
          // same replicated answer, so it must fire its own source-appropriate
          // webhook (using the child's own messageId/threadId), not just the parent's.
          await this.notifyCustomerOnClose(
            child,
            updates.answer ?? '',
            updates.sources ?? [],
            authorName,
            session,
          );
        }
        if (childQuestions.length) {
          console.log(
            `[approveAnswer] Closed ${childQuestions.length} queue_duplicate child question(s) of ${questionId} and replicated the answer (closedBy: System).`,
          );
        }
      } catch (childErr: any) {
        console.error(
          '[approveAnswer] Failed to propagate close to queue_duplicate children:',
          childErr?.message,
        );
      }

      //  WEBHOOK HANDLERS — notify the parent question's customer.
      await this.notifyCustomerOnClose(
        question,
        updates.answer ?? '',
        updates.sources ?? [],
        authorName,
        session,
        closeStatus,
      );

      return result;
    });

    // After commit: the question is now closed — free the auditor (and any gate
    // keeper) assigned to it so the role queue cron can give them another.
    if (updates.questionId) {
      await this.questionService.freeRoleAssigneeOnStatusChange(updates.questionId);
    }
    return approveResult;
  }

  async goldenFaq(
    userId: string,
    page: number,
    limit: number,
    search: string,
  ): Promise<{ faqs: any[]; totalFaqs: number }> {
    return this.answerFaqService.goldenFaq(userId, page, limit, search);
  }

  async getAnswerByMessageOrThreadId(
    id: string,
  ): Promise<{
    question: string;
    answer: string;
    metadata: {
      answeredBy: string | null;
      sources: { sourceName?: string; source: string; page?: string | number }[];
    };
  }> {
    const question = await this.questionRepo.getByMessageId(id) || await this.questionRepo.getByThreadId(id);
    if (!question) {
      throw new NotFoundError(`Question with messageId or threadId ${id} not found`);
    }

    const answers = await this.answerRepo.getFinalAnswersByQuestionIds([question._id as string]);
    if (!answers || answers.length === 0) {
      throw new NotFoundError(`Final answer for question ${id} not found`);
    }

    const answer = answers[0];
    let answeredBy = null;
    if (answer.authorId) {
      const usersCollection = await this.mongoDatabase.getCollection('users');
      const authorIdObj = typeof answer.authorId === 'string' ? new (await import('mongodb')).ObjectId(answer.authorId) : answer.authorId;
      const user = await usersCollection.findOne({ _id: authorIdObj });
      if (user) {
        answeredBy = `${user.firstName || ''} ${user.lastName || ''}`.trim();
      }
    }

    return {
      question: question.question || question.text || '',
      answer: answer.answer || '',
      metadata: {
        answeredBy: answeredBy,
        sources: answer.sources?.map((s: any) => ({
          sourceName: s.sourceName,
          source: s.source,
          page: s.page
        })) || []
      }
    };
  }

  async detectChemicals(text: string): Promise<ChemicalDetectionResponse> {
    if (!text || !text.trim()) {
      return { matches: [] };
    }
    const result = await this.aiService.detectChemicals(text);
    if (!result) {
      throw new InternalServerError(
        'Chemical verification service is temporarily unavailable. Please try again later.',
      );
    }
    return result;
  }
}

