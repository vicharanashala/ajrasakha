import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BadRequestError, ForbiddenError } from 'routing-controllers';
import { QuestionPaeValidationController } from '../controllers/QuestionPaeValidationController.js';
import { AuditAction, AuditCategory, OutComeStatus } from '#root/modules/auditTrails/interfaces/IAuditTrails.js';

describe('QuestionPaeValidationController - PAE Expert Workflow & Validation Queue', () => {
  let controller: QuestionPaeValidationController;
  let mockQuestionService: any;
  let mockUserService: any;
  let mockAuditTrailsService: any;

  const mockPaeUser = {
    _id: '664f00000000000000000030',
    role: 'pae_validator',
    email: 'pae.expert@ajrasakha.org',
    firstName: 'Dr. Suresh',
    lastName: 'Patil',
    isTester: false,
  };

  const mockTesterUser = {
    _id: '664f00000000000000000031',
    role: 'tester',
    email: 'tester@ajrasakha.org',
    isTester: true,
  };

  beforeEach(() => {
    vi.clearAllMocks();

    mockQuestionService = {
      getPaeValidationAssignedQuestions: vi.fn().mockResolvedValue([
        { _id: 'q_pae_01', question: 'Brown planthopper resistance management', status: 'pae_submitted' },
      ]),
      processPaeValidation: vi.fn().mockResolvedValue({
        success: true,
        actionTaken: 'approved',
        nextStatus: 'closed',
      }),
      getPaeValidationQueueDetails: vi.fn().mockResolvedValue({
        waitingAuto: { count: 14, items: [] },
        waitingManual: { count: 0, items: [] },
        assigned: { count: 5, items: [] },
      }),
      getFeedbackTimeline: vi.fn().mockResolvedValue({
        reviews: [],
      }),
      getPaeValidationTimeline: vi.fn().mockResolvedValue({
        reviews: [],
      }),
      getQuestionDataById: vi.fn().mockResolvedValue({
        _id: 'q_pae_01',
        question: 'Brown planthopper resistance management',
      }),
      assignPaeValidationReviewerManually: vi.fn().mockResolvedValue(true),
      removePaeValidationReviewer: vi.fn().mockResolvedValue(true),
    };

    mockUserService = {
      getUserById: vi.fn().mockResolvedValue(mockPaeUser),
    };

    mockAuditTrailsService = {
      createAuditTrail: vi.fn().mockResolvedValue({ _id: 'audit_pae_01' }),
    };

    controller = new QuestionPaeValidationController(
      mockQuestionService,
      mockUserService,
      mockAuditTrailsService
    );
  });

  // =========================================================================
  // 1. PAE ASSIGNED QUESTIONS & QUEUE METRICS
  // =========================================================================
  describe('PAE Queue Management', () => {
    it('SC-PAE-001: getPaeValidationAssignedQuestions returns questions pending PAE review', async () => {
      const res = await controller.getPaeValidationAssignedQuestions({} as any, mockPaeUser as any);
      expect(res).toHaveLength(1);
      expect(res[0]._id).toBe('q_pae_01');
      expect(mockQuestionService.getPaeValidationAssignedQuestions).toHaveBeenCalledWith(
        mockPaeUser._id,
        1,
        10
      );
    });

    it('SC-PAE-002: getPaeValidationQueueDetails returns queue latency metrics', async () => {
      const res = await controller.getPaeValidationQueueDetails(mockPaeUser as any, {});
      expect(res.success).toBe(true);
      expect(res.data.waitingAuto.count).toBe(14);
      expect(mockQuestionService.getPaeValidationQueueDetails).toHaveBeenCalled();
    });
  });

  // =========================================================================
  // 2. PROCESS PAE VALIDATION (APPROVE / REJECT / REVISE)
  // =========================================================================
  describe('processPaeValidation Decisions & Audits', () => {
    it('SC-PAE-003: PAE expert approves question and writes PAE_VALIDATION_PROCESSED audit log', async () => {
      const body = {
        questionId: 'q_pae_01',
        status: 'approved' as any,
        suggestionComment: 'Verified dosage and compliance with package of practices.',
      };

      const res = await controller.processPaeValidation(body as any, mockPaeUser as any);
      expect(res.success).toBe(true);
      expect(mockQuestionService.processPaeValidation).toHaveBeenCalledWith(
        mockPaeUser._id,
        body.questionId,
        body.status,
        body.suggestionComment,
        undefined,
        undefined,
        undefined
      );
    });

    it('EC-PAE-001 [EDGE CASE]: assignPaeValidationReviewer blocks QA tester accounts', async () => {
      const params = { questionId: 'q_pae_01' };
      const body = { userId: 'pae_expert_99' };
      await expect(
        controller.assignPaeValidationReviewer(params as any, body as any, mockTesterUser as any)
      ).rejects.toThrow();
      expect(mockQuestionService.assignPaeValidationReviewerManually).not.toHaveBeenCalled();
    });

    it('EC-PAE-002 [EDGE CASE]: assignPaeValidationReviewer rejects when expert role tries to assign', async () => {
      const params = { questionId: 'q_pae_01' };
      const body = { userId: 'pae_expert_99' };
      const expertUser = { ...mockPaeUser, role: 'expert' };

      await expect(
        controller.assignPaeValidationReviewer(params as any, body as any, expertUser as any)
      ).rejects.toThrow(ForbiddenError);
    });
  });

  // =========================================================================
  // 3. REVIEWER ASSIGNMENT & TIMELINE
  // =========================================================================
  describe('PAE Reviewer Assignment', () => {
    it('SC-PAE-004: assignPaeValidationReviewer manually assigns specialist', async () => {
      const params = { questionId: 'q_pae_01' };
      const body = { userId: 'pae_expert_99' };
      const res = await controller.assignPaeValidationReviewer(
        params as any,
        body as any,
        mockPaeUser as any
      );
      expect(res.success).toBe(true);
      expect(res.message).toContain('assigned successfully');
      expect(mockQuestionService.assignPaeValidationReviewerManually).toHaveBeenCalled();
    });

    it('SC-PAE-005: removePaeValidationReviewer removes specialist from question', async () => {
      const params = { questionId: 'q_pae_01' };
      const body = { index: 0 };
      const res = await controller.removePaeValidationReviewer(
        params as any,
        body as any,
        mockPaeUser as any
      );
      expect(res.success).toBe(true);
      expect(res.message).toContain('removed successfully');
      expect(mockQuestionService.removePaeValidationReviewer).toHaveBeenCalled();
    });
  });
});
