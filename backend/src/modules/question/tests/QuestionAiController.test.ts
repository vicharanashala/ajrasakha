import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QuestionAiController } from '../controllers/QuestionAiController.js';
import { AuditAction, AuditCategory, OutComeStatus } from '#root/modules/auditTrails/interfaces/IAuditTrails.js';

describe('QuestionAiController - AI Initial Answers, Deduplication & Hold Management', () => {
  let controller: QuestionAiController;
  let mockQuestionService: any;
  let mockUserService: any;
  let mockAuditTrailsService: any;

  const mockModeratorUser = {
    _id: '664f00000000000000000040',
    role: 'moderator',
    email: 'moderator@ajrasakha.org',
    firstName: 'Content',
    lastName: 'Moderator',
    isTester: false,
  };

  const mockTesterUser = {
    _id: '664f00000000000000000041',
    role: 'tester',
    email: 'tester@ajrasakha.org',
    isTester: true,
  };

  beforeEach(() => {
    vi.clearAllMocks();

    mockQuestionService = {
      getChatbotDetails: vi.fn().mockResolvedValue({
        sessionId: 'sess_123',
        botName: 'AnnamAI Assistant',
        confidenceScore: 0.91,
      }),
      getMatchedQuestion: vi.fn().mockResolvedValue({
        _id: 'q_100',
        content: 'AnnamAI Assistant',
        messageId: 'msg_1',
      }),
      manualCheckDuplicate: vi.fn().mockResolvedValue({
        isDuplicate: true,
        message: 'Duplicate found',
        referenceQuestionId: 'q_existing_55',
      }),
      holdQuestion: vi.fn().mockResolvedValue({ id: 'q_100' }),
      generateAiInitialAnswer: vi.fn().mockResolvedValue('Recommended fertilizer dose: 100:50:50 NPK kg/ha.'),
      getQuestionById: vi.fn().mockResolvedValue({
        _id: 'q_100',
        text: 'Recommended fertilizer for wheat?',
        aiInitialAnswer: null,
      }),
      approveAiInitialAnswer: vi.fn().mockResolvedValue({
        approved: true,
        finalizedAnswer: 'Recommended fertilizer dose: 100:50:50 NPK kg/ha.',
      }),
    };

    mockUserService = {
      getUserById: vi.fn().mockResolvedValue(mockModeratorUser),
    };

    mockAuditTrailsService = {
      createAuditTrail: vi.fn().mockResolvedValue({ _id: 'audit_ai_01' }),
    };

    controller = new QuestionAiController(
      mockQuestionService,
      mockUserService,
      mockAuditTrailsService
    );
  });

  // =========================================================================
  // 1. CHATBOT DETAILS & DEDUPLICATION
  // =========================================================================
  describe('Chatbot & Duplicate Detection', () => {
    it('SC-AI-001: getChatbotDetails retrieves bot telemetry for question', async () => {
      const res = await controller.getChatbotDetails(
        { questionId: 'q_100' } as any,
        mockModeratorUser as any
      );
      expect(res.success).toBe(true);
      expect(res.data.content).toBe('AnnamAI Assistant');
      expect(mockQuestionService.getMatchedQuestion).toHaveBeenCalledWith('q_100', mockModeratorUser._id);
    });

    it('SC-AI-002: manualCheckDuplicate detects semantic duplicates against Golden DB', async () => {
      const res = await controller.manualCheckDuplicate(
        { questionId: 'q_100' } as any,
        mockModeratorUser as any
      );
      expect(res.isDuplicate).toBe(true);
      expect(mockQuestionService.manualCheckDuplicate).toHaveBeenCalledWith('q_100');
    });
  });

  // =========================================================================
  // 2. HOLD & UNHOLD WORKFLOWS
  // =========================================================================
  describe('holdQuestion Workflow', () => {
    it('SC-AI-003: holdQuestion flags question as on-hold with reason and audit log', async () => {
      const body = { action: 'hold' as const };
      const res = await controller.holdQuestion(
        { questionId: 'q_100' } as any,
        mockModeratorUser as any,
        body
      );
      expect(res.id).toBe('q_100');
      expect(mockQuestionService.holdQuestion).toHaveBeenCalledWith(
        'q_100',
        mockModeratorUser._id,
        'hold'
      );
      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalledWith(
        expect.objectContaining({
          category: AuditCategory.QUESTION,
          action: AuditAction.QUESTION_HOLD,
          outcome: expect.objectContaining({ status: OutComeStatus.SUCCESS }),
        })
      );
    });

    it('EC-AI-001 [EDGE CASE]: holdQuestion blocks tester users via verifyNotTester', async () => {
      const body = { action: 'hold' as const };
      await expect(
        controller.holdQuestion({ questionId: 'q_100' } as any, mockTesterUser as any, body)
      ).rejects.toThrow();
      expect(mockQuestionService.holdQuestion).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // 3. AI INITIAL ANSWER GENERATION & APPROVAL
  // =========================================================================
  describe('AI Answer Generation & Approval', () => {
    it('SC-AI-004: generateAiInitialAnswer generates draft using LLM proxy', async () => {
      const res = await controller.generateAiInitialAnswer(
        { questionId: 'q_100' } as any,
        { userId: mockModeratorUser._id } as any
      );
      expect(res).toBe('Recommended fertilizer dose: 100:50:50 NPK kg/ha.');
      expect(mockQuestionService.generateAiInitialAnswer).toHaveBeenCalledWith('q_100');
    });

    it('SC-AI-005: approveInitialAnswer approves draft and logs APPROVE_AI_INITIAL_ANSWER audit', async () => {
      const body = { answer: 'Recommended fertilizer dose: 100:50:50 NPK kg/ha.' };
      const res = await controller.approveInitialAnswer(
        { questionId: 'q_100' } as any,
        body as any,
        mockModeratorUser as any
      );
      expect(res.approved).toBe(true);
      expect(mockQuestionService.approveAiInitialAnswer).toHaveBeenCalledWith('q_100', body.answer);
      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalledWith(
        expect.objectContaining({
          category: AuditCategory.QUESTION,
          action: AuditAction.APPROVE_AI_INITIAL_ANSWER,
        })
      );
    });

    it('EC-AI-002 [EDGE CASE]: approveInitialAnswer blocks tester accounts', async () => {
      const body = { answer: 'Any answer' };
      await expect(
        controller.approveInitialAnswer({ questionId: 'q_100' } as any, body as any, mockTesterUser as any)
      ).rejects.toThrow();
      expect(mockQuestionService.approveAiInitialAnswer).not.toHaveBeenCalled();
    });
  });
});
