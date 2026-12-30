import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BadRequestError, NotFoundError, ForbiddenError, InternalServerError } from 'routing-controllers';
import {
  QuestionController,
  QuestionIngestionController,
  QuestionAllocationController,
  QuestionFeedbackController,
  QuestionPaeValidationController,
  QuestionReportController,
  QuestionAiController,
  QuestionMaintenanceController,
} from '../controllers/index.js';
import { coreModuleControllers } from '../../core/index.js';

describe('Question Controllers - Comprehensive Unit & Scenario Suite', () => {
  let mockQuestionService: any;
  let mockUserService: any;
  let mockAuditTrailsService: any;
  let mockCheckOverlapsService: any;

  const mockAdminUser = {
    _id: '664f00000000000000000001',
    role: 'admin',
    email: 'admin@ajrasakha.org',
    firstName: 'Admin',
    lastName: 'User',
    isTester: false,
  };

  const mockReviewerUser = {
    _id: '664f00000000000000000002',
    role: 'reviewer',
    email: 'reviewer@ajrasakha.org',
    firstName: 'Reviewer',
    lastName: 'Expert',
    isTester: false,
  };

  const mockTesterUser = {
    _id: '664f00000000000000000003',
    role: 'tester',
    email: 'tester@ajrasakha.org',
    firstName: 'QA',
    lastName: 'Tester',
    isTester: true,
  };

  beforeEach(() => {
    vi.clearAllMocks();

    mockQuestionService = {
      getQuestionStatusSummary: vi.fn().mockResolvedValue({ total: 120, pending: 15, in_review: 45, closed: 60 }),
      getByContextId: vi.fn().mockResolvedValue([{ _id: 'q101', question: 'How to control blast in paddy?' }]),
      getAllocatedQuestions: vi.fn().mockResolvedValue([{ _id: 'q101', question: 'Paddy blast control' }]),
      getAllocatedQuestionPage: vi.fn().mockResolvedValue({ _id: 'q101', question: 'Paddy blast control', page: 1 }),
      getDetailedQuestions: vi.fn().mockResolvedValue({ questions: [{ _id: 'q101' }], totalPages: 1 }),
      getQuestionAndReviewLevel: vi.fn().mockResolvedValue({ questions: [], reviewLevel: 1 }),
      checkStatus: vi.fn().mockResolvedValue([{ question_id: 'q101', status: 'in_review' }]),
      sendOutReachQuestionsMail: vi.fn().mockResolvedValue({ success: true, count: 10 }),
      bulkDeleteQuestions: vi.fn().mockResolvedValue({ success: true, deletedCount: 2 }),
      checkSubmissionExists: vi.fn().mockResolvedValue(true),
      getQuestionById: vi.fn().mockResolvedValue({ _id: 'q101', question: 'Paddy blast control', status: 'open' }),
      getQuestionFullData: vi.fn().mockResolvedValue({
        question: { _id: 'q101', question: 'Paddy blast control' },
        approved_moderator: null,
        assigned_moderator: 'mod1',
        assigned_gate_keeper: null,
        assigned_auditor: null,
        isAssignedModerator: true,
        isAssignedGateKeeper: false,
        isAssignedAuditor: false,
      }),
      updateQuestion: vi.fn().mockResolvedValue({ modifiedCount: 1 }),
      deleteQuestion: vi.fn().mockResolvedValue({ deletedCount: 1 }),
    };

    mockUserService = {
      getUserById: vi.fn().mockResolvedValue(mockReviewerUser),
    };

    mockAuditTrailsService = {
      createAuditTrail: vi.fn().mockResolvedValue({ _id: 'audit_01' }),
    };

    mockCheckOverlapsService = {
      checkOverlaps: vi.fn().mockResolvedValue({ overlaps: [] }),
      runMigration: vi.fn().mockResolvedValue({ status: 'completed' }),
      migrateFirebaseUsers: vi.fn().mockResolvedValue({ migrated: 5 }),
    };
  });

  // =========================================================================
  // 1. QUESTION CONTROLLER - CORE WORKFLOWS & EDGE CASES
  // =========================================================================
  describe('QuestionController - Workloads, Single Ownership & Edge Cases', () => {
    let controller: QuestionController;

    beforeEach(() => {
      controller = new QuestionController(mockQuestionService, mockAuditTrailsService);
    });

    it('SC-Q-001: getQuestionStatusSummary returns status breakdown summary', async () => {
      const result = await controller.getQuestionStatusSummary({} as any, {} as any);
      expect(result).toHaveProperty('success', true);
      expect(result.data).toEqual({ total: 120, pending: 15, in_review: 45, closed: 60 });
      expect(mockQuestionService.getQuestionStatusSummary).toHaveBeenCalledTimes(1);
    });

    it('SC-Q-002: getByContextId retrieves questions mapped to context', async () => {
      const res = await controller.getByContextId({ contextId: 'ctx_999' } as any);
      expect(res).toHaveLength(1);
      expect(res[0]._id).toBe('q101');
      expect(mockQuestionService.getByContextId).toHaveBeenCalledWith('ctx_999');
    });

    it('SC-Q-003 [EDGE CASE]: getAllocatedQuestions strictly enforces single-ownership for reviewer', async () => {
      // Reviewer attempts to pass query.user = 'other_user' to spy on queues
      const query = { user: 'other_user_id' } as any;
      await controller.getAllocatedQuestions(query, {} as any, mockReviewerUser as any);

      // Target user ID MUST default to reviewer's own userId
      expect(mockQuestionService.getAllocatedQuestions).toHaveBeenCalledWith(
        mockReviewerUser._id,
        query,
        {}
      );
    });

    it('SC-Q-004: getAllocatedQuestions permits Admin to inspect target user queues', async () => {
      const query = { user: 'reviewer_123' } as any;
      await controller.getAllocatedQuestions(query, {} as any, mockAdminUser as any);

      // Admin can inspect reviewer_123
      expect(mockQuestionService.getAllocatedQuestions).toHaveBeenCalledWith(
        'reviewer_123',
        query,
        {}
      );
    });

    it('EC-Q-001 [EDGE CASE]: checkStatus rejects non-array question_ids with BadRequestError', async () => {
      await expect(controller.checkStatus({ question_ids: 'not-an-array' as any })).rejects.toThrow(
        BadRequestError
      );
      await expect(controller.checkStatus({ question_ids: null as any })).rejects.toThrow(
        BadRequestError
      );
    });

    it('SC-Q-005: checkStatus accepts valid array of IDs and returns status map', async () => {
      const res = await controller.checkStatus({ question_ids: ['q101'] });
      expect(res.success).toBe(true);
      expect(res.data).toEqual([{ question_id: 'q101', status: 'in_review' }]);
    });

    it('SC-Q-006: outreachQuestions records audit trail on successful mail dispatch', async () => {
      const body = { startDate: '2026-01-01', endDate: '2026-01-31', emails: ['officer@kvk.in'] };
      const res = await controller.outreachQuestions(body as any, mockAdminUser as any);
      expect(res).toEqual({ success: true, count: 10 });
      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalledWith(
        expect.objectContaining({
          outcome: expect.objectContaining({ status: 'SUCCESS' }),
        })
      );
    });

    it('EC-Q-002 [EDGE CASE]: outreachQuestions records FAILED audit trail when mail fails', async () => {
      mockQuestionService.sendOutReachQuestionsMail.mockRejectedValueOnce(new Error('SMTP timeout'));
      const body = { startDate: '2026-01-01', endDate: '2026-01-31', emails: ['officer@kvk.in'] };

      await expect(controller.outreachQuestions(body as any, mockAdminUser as any)).rejects.toThrow('SMTP timeout');
      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalledWith(
        expect.objectContaining({
          outcome: expect.objectContaining({
            status: 'FAILED',
            errorMessage: 'SMTP timeout',
          }),
        })
      );
    });

    it('EC-Q-003 [EDGE CASE]: bulkDeleteQuestions blocks tester users via verifyNotTester', async () => {
      await expect(
        controller.bulkDeleteQuestions({ questionIds: ['q101'] } as any, mockTesterUser as any)
      ).rejects.toThrow();
      expect(mockQuestionService.bulkDeleteQuestions).not.toHaveBeenCalled();
    });

    it('SC-Q-007: bulkDeleteQuestions successfully performs deletion with before/after audit log', async () => {
      const res = await controller.bulkDeleteQuestions({ questionIds: ['q101'] } as any, mockAdminUser as any);
      expect(res).toEqual({ success: true, deletedCount: 2 });
      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalledTimes(1);
    });

    it('EC-Q-004 [EDGE CASE]: getQuestionFull throws NotFoundError if question does not exist', async () => {
      mockQuestionService.getQuestionFullData.mockResolvedValueOnce({ question: null });
      await expect(
        controller.getQuestionFull({ questionId: 'non_existent' } as any, {} as any, mockReviewerUser as any)
      ).rejects.toThrow(NotFoundError);
    });

    it('SC-Q-008: getQuestionFull returns full question data when found', async () => {
      const res = await controller.getQuestionFull({ questionId: 'q101' } as any, {} as any, mockReviewerUser as any);
      expect(res.success).toBe(true);
      expect(res.data._id).toBe('q101');
      expect(res.data.assigned_moderator).toBe('mod1');
    });

    it('SC-Q-009: checkSubmissionExists returns boolean flag', async () => {
      const res = await controller.checkSubmissionExists({ questionId: 'q101' } as any);
      expect(res.exists).toBe(true);
    });
  });

  // =========================================================================
  // 2. INGESTION, ALLOCATION, AND FEEDBACK CONTROLLERS
  // =========================================================================
  describe('Question Auxiliary Controllers - Ingestion, Allocation & Governance', () => {
    it('SC-Q-010: QuestionIngestionController handles ingestion and thread creation', () => {
      const controller = new QuestionIngestionController(mockQuestionService, mockAuditTrailsService);
      expect(controller).toBeDefined();
      expect(typeof controller.addQuestion).toBe('function');
      expect(typeof controller.createAccAgentThread).toBe('function');
      expect(typeof controller.extractAccAgentData).toBe('function');
      expect(typeof controller.getQuestionFromCallContext).toBe('function');
    });

    it('SC-Q-011: QuestionAllocationController exposes queue balance & reallocation methods', () => {
      const controller = new QuestionAllocationController(mockQuestionService, mockUserService, mockAuditTrailsService);
      expect(controller).toBeDefined();
      expect(typeof controller.getQueueDetails).toBe('function');
      expect(typeof controller.toggleAutoAllocate).toBe('function');
      expect(typeof controller.reAllocateLessWorkload).toBe('function');
      expect(typeof controller.bulkAllocatePaeExperts).toBe('function');
      expect(typeof controller.replaceQueueExpert).toBe('function');
    });

    it('SC-Q-012: QuestionFeedbackController exposes feedback lifecycle', () => {
      const controller = new QuestionFeedbackController(mockQuestionService, mockUserService, mockAuditTrailsService);
      expect(controller).toBeDefined();
      expect(typeof controller.getFeedbacks).toBe('function');
      expect(typeof controller.assignFeedbackReviewerManually).toBe('function');
      expect(typeof controller.handleFeedbackAction).toBe('function');
    });

    it('SC-Q-013: QuestionPaeValidationController exposes PAE review pipelines', () => {
      const controller = new QuestionPaeValidationController(mockQuestionService, mockUserService, mockAuditTrailsService);
      expect(controller).toBeDefined();
      expect(typeof controller.getPaeValidationAssignedQuestions).toBe('function');
      expect(typeof controller.processPaeValidation).toBe('function');
      expect(typeof controller.assignPaeValidationReviewer).toBe('function');
    });

    it('SC-Q-014: QuestionAiController exposes AI draft generation and initial approval', () => {
      const controller = new QuestionAiController(mockQuestionService, mockUserService, mockAuditTrailsService);
      expect(controller).toBeDefined();
      expect(typeof controller.generateAiInitialAnswer).toBe('function');
      expect(typeof controller.approveInitialAnswer).toBe('function');
      expect(typeof controller.manualCheckDuplicate).toBe('function');
      expect(typeof controller.holdQuestion).toBe('function');
    });

    it('SC-Q-015: QuestionReportController exposes TAT and duplicate report downloads', () => {
      const controller = new QuestionReportController(mockQuestionService, mockAuditTrailsService);
      expect(controller).toBeDefined();
      expect(typeof controller.downloadQuestionReport).toBe('function');
      expect(typeof controller.downloadTatReport).toBe('function');
      expect(typeof controller.downloadOverallReport).toBe('function');
    });

    it('SC-Q-016: QuestionMaintenanceController exposes migration and overlap checkers', () => {
      const controller = new QuestionMaintenanceController(mockQuestionService, mockCheckOverlapsService);
      expect(controller).toBeDefined();
      expect(typeof controller.checkOverlaps).toBe('function');
      expect(typeof controller.migrateFirebaseUsers).toBe('function');
    });

    it('SC-Q-017: Verifies all question controllers registered in coreModuleControllers', () => {
      expect(coreModuleControllers).toContain(QuestionController);
      expect(coreModuleControllers).toContain(QuestionIngestionController);
      expect(coreModuleControllers).toContain(QuestionAllocationController);
      expect(coreModuleControllers).toContain(QuestionFeedbackController);
      expect(coreModuleControllers).toContain(QuestionPaeValidationController);
      expect(coreModuleControllers).toContain(QuestionReportController);
      expect(coreModuleControllers).toContain(QuestionAiController);
      expect(coreModuleControllers).toContain(QuestionMaintenanceController);
    });

    it('SC-Q-018: exportQuestionsByState streams XLSX download with attachment headers and handles empty state', async () => {
      mockQuestionService.exportQuestionsByState = vi
        .fn()
        .mockResolvedValueOnce(Uint8Array.from([80, 75, 3, 4]))
        .mockResolvedValueOnce(null);

      const controller = new QuestionController(mockQuestionService, mockAuditTrailsService);
      const mockRes: any = {
        setHeader: vi.fn(),
        status: vi.fn().mockReturnThis(),
        json: vi.fn(),
      };

      const buf = await controller.exportQuestionsByState({ state: 'Uttar Pradesh' } as any, mockAdminUser as any, mockRes);
      expect(mockQuestionService.exportQuestionsByState).toHaveBeenCalledWith('Uttar Pradesh');
      expect(mockRes.setHeader).toHaveBeenCalledWith(
        'Content-Disposition',
        expect.stringContaining('questions_Uttar_Pradesh_'),
      );
      expect(Buffer.isBuffer(buf)).toBe(true);
      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalled();

      // Empty state returns structured non-download response without throwing
      const emptyRes = await controller.exportQuestionsByState({ state: 'Goa' } as any, mockAdminUser as any, mockRes);
      expect(emptyRes).toBeUndefined();
      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith({
        success: false,
        message: 'No questions found for state: Goa',
      });
    });
  });
});
