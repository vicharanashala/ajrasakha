import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CommentController } from '../controllers/CommentController.js';
import { AuditAction, AuditCategory, OutComeStatus } from '#root/modules/auditTrails/interfaces/IAuditTrails.js';

describe('CommentController - Expert Collaboration & Answer Annotations Suite', () => {
  let controller: CommentController;
  let mockCommentService: any;
  let mockAuditTrailsService: any;
  let mockQuestionService: any;

  const mockExpertUser = {
    _id: '664f00000000000000000070',
    role: 'expert',
    email: 'expert@ajrasakha.org',
    firstName: 'Dr. Ramesh',
    lastName: 'Gowda',
    isTester: false,
  };

  const mockTesterUser = {
    _id: '664f00000000000000000071',
    role: 'tester',
    email: 'tester@ajrasakha.org',
    isTester: true,
  };

  beforeEach(() => {
    vi.clearAllMocks();

    mockCommentService = {
      getComments: vi.fn().mockResolvedValue({
        comments: [{ _id: 'comm_1', text: 'Please verify harvest waiting period (PHI).' }],
        total: 1,
      }),
      addComment: vi.fn().mockResolvedValue(true),
    };

    mockAuditTrailsService = {
      createAuditTrail: vi.fn().mockResolvedValue({ _id: 'audit_comm_01' }),
    };

    mockQuestionService = {
      getQuestionById: vi.fn().mockResolvedValue({ _id: 'q_100', text: 'Paddy blast control' }),
    };

    controller = new CommentController(
      mockCommentService,
      mockAuditTrailsService,
      mockQuestionService
    );
  });

  it('SC-COMM-001: getComments returns paginated comments for an answer', async () => {
    const params = { questionId: 'q_100', answerId: 'ans_101' };
    const query = { page: 1, limit: 10 };
    const res = await controller.getComments(params as any, query as any);
    expect(res.comments).toHaveLength(1);
    expect(mockCommentService.getComments).toHaveBeenCalledWith('q_100', 'ans_101', 1, 10);
  });

  it('SC-COMM-002: Expert adds comment and creates COMMENT_CREATED audit trail', async () => {
    const params = { questionId: 'q_100', answerId: 'ans_101' };
    const body = { text: 'Please verify harvest waiting period (PHI).' };

    const res = await controller.addComment(params as any, body as any, mockExpertUser as any);
    expect(res).toBe(true);
    expect(mockCommentService.addComment).toHaveBeenCalledWith(
      'q_100',
      'ans_101',
      body.text,
      mockExpertUser._id
    );
    expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalledWith(
      expect.objectContaining({
        category: AuditCategory.EXPERTS_CATEGORY,
        action: AuditAction.EXPERTS_ADD_COMMENT,
        outcome: expect.objectContaining({ status: OutComeStatus.SUCCESS }),
      })
    );
  });

  it('EC-COMM-001 [EDGE CASE]: addComment blocks tester users via verifyNotTester', async () => {
    const params = { questionId: 'q_100', answerId: 'ans_101' };
    const body = { text: 'Test comment' };
    await expect(controller.addComment(params as any, body as any, mockTesterUser as any)).rejects.toThrow();
    expect(mockCommentService.addComment).not.toHaveBeenCalled();
  });
});
