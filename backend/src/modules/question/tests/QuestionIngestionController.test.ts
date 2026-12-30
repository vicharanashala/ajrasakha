import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BadRequestError, InternalServerError } from 'routing-controllers';
import { QuestionIngestionController } from '../controllers/QuestionIngestionController.js';
import { AuditAction, AuditCategory, OutComeStatus } from '#root/modules/auditTrails/interfaces/IAuditTrails.js';

describe('QuestionIngestionController - Farmer Ingestion & HITL ACC Agent Suite', () => {
  let controller: QuestionIngestionController;
  let mockQuestionService: any;
  let mockAuditTrailsService: any;

  const mockFarmerUser = {
    _id: '664f00000000000000000020',
    role: 'farmer',
    email: 'farmer@annam.ai',
    firstName: 'Basavaraj',
    lastName: 'Kulkarni',
    isTester: false,
  };

  const mockTesterUser = {
    _id: '664f00000000000000000021',
    role: 'tester',
    email: 'tester@annam.ai',
    isTester: true,
  };

  beforeEach(() => {
    vi.clearAllMocks();

    mockQuestionService = {
      addQuestion: vi.fn().mockResolvedValue({
        data: {
          _id: '664f00000000000000000025',
          question: 'Whitefly infestation in Bt Cotton crop',
          details: { crop: 'Cotton', state: 'Karnataka' },
        },
      }),
      createAccAgentThread: vi.fn().mockResolvedValue({
        thread_id: 'thread_acc_123',
      }),
      extractAccAgentData: vi.fn().mockResolvedValue({
        extracted_crop: 'Cotton',
        extracted_query: 'Whitefly',
        extracted_state: 'Karnataka',
        extracted_district: 'Belagavi',
      }),
      updateAccAgentState: vi.fn().mockResolvedValue({ updated: true }),
      getAccAgentState: vi.fn().mockResolvedValue({
        answer: 'Spray Flonicamid 50 WG @ 0.3g per litre of water.',
        confidence: 0.94,
      }),
      getQuestionFromRawContext: vi.fn().mockResolvedValue({
        extractedQuestion: 'Pest identification request',
      }),
      getQuestionFromCallContext: vi.fn().mockResolvedValue([
        {
          id: 'q_gen_1',
          question: 'cotton leaves curl',
          agri_specialist: 'Dr. Rao',
          answer: 'Flonicamid recommended',
          referenceSource: 'KAU POP',
        },
      ]),
      getCallSummary: vi.fn().mockResolvedValue({
        summary: 'Farmer reports upward leaf curl in cotton indicative of sucking pests.',
        callDurationSec: 145,
      }),
    };

    mockAuditTrailsService = {
      createAuditTrail: vi.fn().mockResolvedValue({ _id: 'audit_ingest_01' }),
    };

    controller = new QuestionIngestionController(
      mockQuestionService,
      mockAuditTrailsService
    );
  });

  // =========================================================================
  // 1. QUESTION INGESTION & SUBMISSION
  // =========================================================================
  describe('addQuestion Ingestion Endpoint', () => {
    it('SC-INGEST-001: Farmer submits valid question and receives generated question ID', async () => {
      const body = {
        question: 'Whitefly infestation in Bt Cotton crop',
        crop: 'Cotton',
        state: 'Karnataka',
        district: 'Belagavi',
      };

      const res = await controller.addQuestion(
        null as any,
        body as any,
        mockFarmerUser as any,
        { body } as any
      );
      expect((res as any).question_id).toBe('664f00000000000000000025');
      expect(mockQuestionService.addQuestion).toHaveBeenCalledWith(
        mockFarmerUser._id,
        body
      );
      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalledWith(
        expect.objectContaining({
          category: AuditCategory.QUESTION,
          action: AuditAction.QUESTION_ADD,
          outcome: expect.objectContaining({ status: OutComeStatus.SUCCESS }),
        })
      );
    });

    it('EC-INGEST-001 [EDGE CASE]: addQuestion blocks tester accounts via verifyNotTester', async () => {
      const body = { question: 'Test question' };
      await expect(
        controller.addQuestion(null as any, body as any, mockTesterUser as any, { body } as any)
      ).rejects.toThrow();
      expect(mockQuestionService.addQuestion).not.toHaveBeenCalled();
    });

    it('EC-INGEST-002 [EDGE CASE]: addQuestion writes FAILED audit trail on service error', async () => {
      mockQuestionService.addQuestion.mockRejectedValueOnce(new Error('Database write conflict'));
      const body = { question: 'Valid question text' };

      await expect(
        controller.addQuestion(null as any, body as any, mockFarmerUser as any, { body } as any)
      ).rejects.toThrow(BadRequestError);
      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalledWith(
        expect.objectContaining({
          outcome: expect.objectContaining({
            status: OutComeStatus.FAILED,
            errorMessage: 'Database write conflict',
          }),
        })
      );
    });
  });

  // =========================================================================
  // 2. HITL ACC AGENT THREAD & STATE MANAGEMENT
  // =========================================================================
  describe('HITL ACC Agent Operations', () => {
    it('SC-INGEST-002: createAccAgentThread initializes new human-in-the-loop thread', async () => {
      const res = await controller.createAccAgentThread();
      expect(res.thread_id).toBe('thread_acc_123');
      expect(mockQuestionService.createAccAgentThread).toHaveBeenCalled();
    });

    it('SC-INGEST-003: extractAccAgentData pulls structured agronomic parameters', async () => {
      const body = { threadId: 'thread_acc_123', transcript: 'Cotton leaves curling' };
      const res = await controller.extractAccAgentData(body as any);
      expect(res.extracted_crop).toBe('Cotton');
      expect(mockQuestionService.extractAccAgentData).toHaveBeenCalledWith(
        body.threadId,
        body.transcript
      );
    });

    it('SC-INGEST-004: resumeAccAgentAndGetAnswer resumes thread and returns verified answer', async () => {
      const body = { threadId: 'thread_acc_123', callUuid: 'call_999' };
      const res = await controller.resumeAccAgentAndGetAnswer(body as any);
      expect(res.answer).toContain('Flonicamid');
      expect(res.confidence).toBe(0.94);
      expect(mockQuestionService.getAccAgentState).toHaveBeenCalledWith(
        body.threadId,
        body.callUuid,
        undefined
      );
    });
  });

  // =========================================================================
  // 3. CALL CONTEXT & AUDIO TRANSCRIPTS
  // =========================================================================
  describe('Call Context & Summary', () => {
    it('SC-INGEST-005: getQuestionFromCallContext retrieves audio and transcript', async () => {
      const body = { query: 'cotton leaves curl', state: 'Karnataka', crop: 'Cotton' };
      const res = await controller.getQuestionFromCallContext(body as any);
      expect(res[0].question).toContain('cotton leaves');
      expect(mockQuestionService.getQuestionFromCallContext).toHaveBeenCalledWith(
        body.query,
        body.state,
        body.crop
      );
    });

    it('SC-INGEST-006: getCallSummary returns structured executive summary', async () => {
      const body = { query: 'raw farmer phone transcript' };
      const res = await controller.getCallSummary(body as any);
      expect(res.summary).toContain('sucking pests');
      expect(res.callDurationSec).toBe(145);
      expect(mockQuestionService.getCallSummary).toHaveBeenCalledWith(body.query);
    });
  });
});
