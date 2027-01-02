import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BadRequestError, InternalServerError } from 'routing-controllers';
import { AnswerController } from '../controllers/AnswerController.js';
import { AuditAction, AuditCategory, OutComeStatus } from '#root/modules/auditTrails/interfaces/IAuditTrails.js';

describe('AnswerController - Peer Review, 3-Approval Rule & Consensus Suite', () => {
  let controller: AnswerController;
  let mockAnswerService: any;
  let mockAuditTrailsService: any;
  let mockQuestionService: any;

  const mockExpertUser = {
    _id: '664f00000000000000000010',
    role: 'expert',
    email: 'expert@ajrasakha.org',
    firstName: 'Agricultural',
    lastName: 'Scientist',
    isTester: false,
  };

  const mockModeratorUser = {
    _id: '664f00000000000000000011',
    role: 'moderator',
    email: 'mod@ajrasakha.org',
    firstName: 'Senior',
    lastName: 'Moderator',
    isTester: false,
  };

  const mockTesterUser = {
    _id: '664f00000000000000000012',
    role: 'tester',
    email: 'tester@ajrasakha.org',
    firstName: 'QA',
    lastName: 'Tester',
    isTester: true,
  };

  beforeEach(() => {
    vi.clearAllMocks();

    mockAnswerService = {
      addAnswer: vi.fn().mockResolvedValue({ insertedId: 'ans_101', isFinalAnswer: false }),
      reviewAnswer: vi.fn().mockResolvedValue({ message: 'Review successfully recorded' }),
      reRouteReviewAnswer: vi.fn().mockResolvedValue({ message: 'Reroute review recorded' }),
      getAnswerById: vi.fn().mockResolvedValue({
        _id: 'ans_101',
        questionId: 'q_100',
        answer: 'Original drafted answer text',
        isFinalAnswer: false,
      }),
      approveAnswer: vi.fn().mockResolvedValue({ modifiedCount: 1, finalized: false }),
      approveLLMAnswer: vi.fn().mockResolvedValue({ modifiedCount: 1, source: 'LLM' }),
      fetchAiInitialAnswer: vi.fn().mockResolvedValue({ answer: 'Suggested AI draft for paddy pest' }),
      getSubmissions: vi.fn().mockResolvedValue([{ questionId: 'q_100', answerCount: 2 }]),
      getFinalAnswerQuestions: vi.fn().mockResolvedValue({ finalizedSubmissions: [] }),
    };

    mockAuditTrailsService = {
      createAuditTrail: vi.fn().mockResolvedValue({ _id: 'audit_ans_01' }),
    };

    mockQuestionService = {
      getQuestionDataById: vi.fn().mockResolvedValue({
        _id: 'q_100',
        question: 'What fungicide should be sprayed for sheath blight in paddy?',
        status: 'in-review',
      }),
    };

    controller = new AnswerController(
      mockAnswerService,
      mockAuditTrailsService,
      mockQuestionService
    );
  });

  // =========================================================================
  // 1. ANSWER CREATION WORKFLOWS & EDGE CASES
  // =========================================================================
  describe('addAnswer - Submission Lifecycle', () => {
    it('SC-ANS-001: Expert submits new answer successfully and creates ANSWER_CREATED audit log', async () => {
      const body = {
        questionId: 'q_100',
        answer: 'Apply Validamycin 3L @ 2.5 ml/litre of water at boot stage.',
        sources: ['TNAU Agritech Portal'],
      };

      const result = await controller.addAnswer(body as any, mockExpertUser as any);
      expect(result).toEqual({ insertedId: 'ans_101', isFinalAnswer: false });
      expect(mockAnswerService.addAnswer).toHaveBeenCalledWith(
        'q_100',
        mockExpertUser._id,
        body.answer,
        body.sources
      );
      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalledWith(
        expect.objectContaining({
          category: AuditCategory.ANSWER,
          action: AuditAction.ANSWER_CREATED,
          outcome: expect.objectContaining({ status: OutComeStatus.SUCCESS }),
        })
      );
    });

    it('EC-ANS-001 [EDGE CASE]: addAnswer blocks tester accounts via verifyNotTester', async () => {
      const body = { questionId: 'q_100', answer: 'Tester test answer' };
      await expect(controller.addAnswer(body as any, mockTesterUser as any)).rejects.toThrow();
      expect(mockAnswerService.addAnswer).not.toHaveBeenCalled();
    });

    it('EC-ANS-002 [EDGE CASE]: addAnswer records FAILED audit log and throws BadRequestError on service failure', async () => {
      mockAnswerService.addAnswer.mockRejectedValueOnce(new Error('Question is locked for answering'));
      const body = { questionId: 'q_100', answer: 'Validamycin' };

      await expect(controller.addAnswer(body as any, mockExpertUser as any)).rejects.toThrow(
        BadRequestError
      );
      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalledWith(
        expect.objectContaining({
          outcome: expect.objectContaining({
            status: OutComeStatus.FAILED,
            errorMessage: 'Question is locked for answering',
          }),
        })
      );
    });
  });

  // =========================================================================
  // 2. PEER REVIEW & 3-APPROVAL RULE CONSENSUS WORKFLOWS
  // =========================================================================
  describe('reviewAnswer - Multi-Round Peer Consensus', () => {
    it('SC-ANS-002: Records standard peer review and logs REVIEW_ANSWER audit trail', async () => {
      const body = {
        questionId: 'q_100',
        answerId: 'ans_101',
        type: 'standard',
        status: 'approved',
        comments: 'Dosage and stage recommended adhere strictly to ICAR guidelines.',
      };

      const result = await controller.reviewAnswer(body as any, mockExpertUser as any);
      expect(result).toEqual({ message: 'Review successfully recorded' });
      expect(mockAnswerService.reviewAnswer).toHaveBeenCalledWith(mockExpertUser._id, body);
      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.REVIEW_ANSWER,
          outcome: expect.objectContaining({ status: OutComeStatus.SUCCESS }),
        })
      );
    });

    it('SC-ANS-003: Dispatches reroute review when review type is reroute', async () => {
      const body = {
        questionId: 'q_100',
        answerId: 'ans_101',
        type: 'reroute',
        status: 'suggest_changes',
        comments: 'Requires entomology expert opinion on stem borer incidence.',
      };

      const result = await controller.reviewAnswer(body as any, mockExpertUser as any);
      expect(result).toEqual({ message: 'Reroute review recorded' });
      expect(mockAnswerService.reRouteReviewAnswer).toHaveBeenCalledWith(mockExpertUser._id, body);
    });

    it('EC-ANS-003 [EDGE CASE]: reviewAnswer rejects tester user submissions', async () => {
      const body = { questionId: 'q_100', type: 'standard' };
      await expect(controller.reviewAnswer(body as any, mockTesterUser as any)).rejects.toThrow();
      expect(mockAnswerService.reviewAnswer).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // 3. APPROVAL, FINALIZATION & GDB PUSH WORKFLOWS
  // =========================================================================
  describe('approveAnswer - Finalization & Staging Pathways', () => {
    it('SC-ANS-004: Standard approval logs APPROVE_ANSWER with before/after diff', async () => {
      const body = {
        answerId: 'ans_101',
        answer: 'Updated dosage: 2 ml/L Validamycin',
      };

      const res = await controller.approveAnswer(body as any, mockModeratorUser as any);
      expect(res).toEqual({ modifiedCount: 1, finalized: false });
      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.APPROVE_ANSWER,
          changes: expect.objectContaining({
            before: { answer: 'Original drafted answer text' },
            after: { answer: 'Updated dosage: 2 ml/L Validamycin' },
          }),
        })
      );
    });

    it('EC-ANS-004 [EDGE CASE]: Editing finalized answer on closed question switches audit action to EDIT_FINAL_ANSWER', async () => {
      mockQuestionService.getQuestionDataById.mockResolvedValueOnce({
        _id: 'q_100',
        status: 'closed',
      });
      mockAnswerService.getAnswerById.mockResolvedValueOnce({
        _id: 'ans_101',
        questionId: 'q_100',
        answer: 'Old final answer',
        isFinalAnswer: true,
      });

      const body = {
        answerId: 'ans_101',
        answer: 'Corrected chemical name in final answer',
      };

      await controller.approveAnswer(body as any, mockModeratorUser as any);
      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.EDIT_FINAL_ANSWER,
        })
      );
    });

    it('EC-ANS-005 [EDGE CASE]: Approving duplicate question switches audit action to PUSH_TO_GDB', async () => {
      mockQuestionService.getQuestionDataById.mockResolvedValueOnce({
        _id: 'q_100',
        status: 'duplicate',
      });

      const body = {
        answerId: 'ans_101',
        answer: 'Consensus verified answer to ingest into Golden DB',
      };

      await controller.approveAnswer(body as any, mockModeratorUser as any);
      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.PUSH_TO_GDB,
        })
      );
    });

    it('SC-ANS-005: Moderator approves LLM answer and logs APPROVE_LLM_ANSWER', async () => {
      const body = {
        questionId: 'q_100',
        answer: 'AI-generated verified answer',
      };

      const res = await controller.approveLLMAnswer(body as any, mockModeratorUser as any);
      expect(res).toEqual({ modifiedCount: 1, source: 'LLM' });
      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.APPROVE_LLM_ANSWER,
        })
      );
    });
  });

  // =========================================================================
  // 4. AUXILIARY QUERIES & PROXY ENDPOINTS
  // =========================================================================
  describe('Submissions, Finalized & AI Proxy', () => {
    it('SC-ANS-006: fetchAiInitialAnswer routes through service proxy', async () => {
      const res = await controller.fetchAiInitialAnswer({ question: 'Paddy blast remedy' } as any);
      expect(res).toEqual({ answer: 'Suggested AI draft for paddy pest' });
      expect(mockAnswerService.fetchAiInitialAnswer).toHaveBeenCalledWith({ question: 'Paddy blast remedy' });
    });

    it('SC-ANS-007: getUnAnsweredQuestions parses date range boundaries to end-of-day', async () => {
      const query = {
        page: 1,
        limit: 10,
        start: '2026-05-01',
        end: '2026-05-15',
        selectedHistoryId: 'hist_1',
      };

      const res = await controller.getUnAnsweredQuestions(query as any, mockExpertUser as any);
      expect(res).toHaveLength(1);
      expect(mockAnswerService.getSubmissions).toHaveBeenCalledWith(
        mockExpertUser._id,
        1,
        10,
        expect.objectContaining({
          from: new Date('2026-05-01'),
        }),
        'hist_1',
        undefined
      );
    });

    it('SC-ANS-008: getfinalAnswerQuestions resolves default "all" filters', async () => {
      const query = {};
      const res = await controller.getfinalAnswerQuestions(query as any, mockExpertUser as any);
      expect(res).toEqual({ finalizedSubmissions: [] });
      expect(mockAnswerService.getFinalAnswerQuestions).toHaveBeenCalledWith(
        'all',
        mockExpertUser._id,
        'all',
        'all'
      );
    });
  });
});
