import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QuestionFeedbackController } from '../controllers/QuestionFeedbackController.js';
import { ForbiddenError, BadRequestError } from 'routing-controllers';
import { ObjectId } from 'mongodb';

describe('QuestionFeedbackController', () => {
  let controller: QuestionFeedbackController;
  let mockQuestionService: any;
  let mockUserService: any;
  let mockAuditTrailsService: any;

  const mockAdminUser: any = {
    _id: new ObjectId('64b1f28b7e21c82f2c123456'),
    email: 'admin@example.com',
    role: 'admin',
    firstName: 'Admin',
    lastName: 'User',
  };

  const mockExpertUser: any = {
    _id: new ObjectId('64b1f28b7e21c82f2c123457'),
    email: 'expert@example.com',
    role: 'expert',
  };

  const mockTesterUser: any = {
    _id: new ObjectId('64b1f28b7e21c82f2c123458'),
    email: 'tester@example.com',
    role: 'tester',
  };

  beforeEach(() => {
    mockQuestionService = {
      getFeedbacks: vi.fn(),
      getQuestionFeedback: vi.fn(),
      getFeedbackQueueDetails: vi.fn(),
      getFeedbackTimeline: vi.fn(),
      getAssignableFeedbackReviewers: vi.fn(),
      assignFeedbackReviewerManually: vi.fn(),
      removeFeedbackReviewer: vi.fn(),
      handleFeedbackAction: vi.fn(),
      handleFeedbackStatusUpdate: vi.fn(),
      getQuestionDataById: vi.fn(),
    };

    mockUserService = {
      getUserById: vi.fn(),
    };

    mockAuditTrailsService = {
      createAuditTrail: vi.fn(),
    };

    controller = new QuestionFeedbackController(
      mockQuestionService,
      mockUserService,
      mockAuditTrailsService,
    );
  });

  describe('getFeedbacks', () => {
    it('should return feedbacks for a question', async () => {
      const mockResult = { items: [], total: 0 };
      mockQuestionService.getFeedbacks.mockResolvedValue(mockResult);

      const res = await controller.getFeedbacks('q-123', 1, 5);
      expect(mockQuestionService.getFeedbacks).toHaveBeenCalledWith('q-123', 1, 5);
      expect(res).toEqual(mockResult);
    });
  });

  describe('getQuestionFeedback', () => {
    it('should return feedback for specific questionId', async () => {
      const mockData = { rating: 5, comments: 'Good' };
      mockQuestionService.getQuestionFeedback.mockResolvedValue(mockData);

      const res = await controller.getQuestionFeedback({ questionId: 'q-123' } as any);
      expect(mockQuestionService.getQuestionFeedback).toHaveBeenCalledWith('q-123');
      expect(res).toEqual({ success: true, data: mockData });
    });
  });

  describe('getFeedbackQueueDetails', () => {
    it('should return queue details for non-expert users', async () => {
      const mockQueue = { unassigned: [] };
      mockQuestionService.getFeedbackQueueDetails.mockResolvedValue(mockQueue);

      const res = await controller.getFeedbackQueueDetails(mockAdminUser);
      expect(mockQuestionService.getFeedbackQueueDetails).toHaveBeenCalled();
      expect(res).toEqual({ success: true, data: mockQueue });
    });

    it('should throw ForbiddenError when user is an expert', async () => {
      await expect(controller.getFeedbackQueueDetails(mockExpertUser)).rejects.toThrow(ForbiddenError);
      expect(mockQuestionService.getFeedbackQueueDetails).not.toHaveBeenCalled();
    });
  });

  describe('getFeedbackTimeline', () => {
    it('should return feedback timeline for question', async () => {
      const mockTimeline = { reviews: [] };
      mockQuestionService.getFeedbackTimeline.mockResolvedValue(mockTimeline);

      const res = await controller.getFeedbackTimeline({ questionId: 'q-123' } as any);
      expect(mockQuestionService.getFeedbackTimeline).toHaveBeenCalledWith('q-123');
      expect(res).toEqual({ success: true, data: mockTimeline });
    });
  });

  describe('getAssignableFeedbackReviewers', () => {
    it('should return assignable reviewers for admin', async () => {
      const mockReviewers = [{ _id: 'u-1', name: 'Reviewer 1' }];
      mockQuestionService.getAssignableFeedbackReviewers.mockResolvedValue(mockReviewers);

      const res = await controller.getAssignableFeedbackReviewers(mockAdminUser);
      expect(mockQuestionService.getAssignableFeedbackReviewers).toHaveBeenCalled();
      expect(res).toEqual({ success: true, data: mockReviewers });
    });

    it('should reject with ForbiddenError for expert user', async () => {
      await expect(controller.getAssignableFeedbackReviewers(mockExpertUser)).rejects.toThrow(ForbiddenError);
    });
  });

  describe('assignFeedbackReviewerManually', () => {
    it('should assign reviewer and create audit trail on success', async () => {
      mockQuestionService.getQuestionDataById.mockResolvedValue({ question: 'How to grow wheat?' });
      mockQuestionService.getFeedbackTimeline.mockResolvedValue({ reviews: [] });
      mockUserService.getUserById.mockResolvedValue({ _id: 'u-reviewer', firstName: 'John', lastName: 'Doe' });
      mockQuestionService.assignFeedbackReviewerManually.mockResolvedValue(true);

      const res = await controller.assignFeedbackReviewerManually(
        { questionId: 'q-123' } as any,
        { userId: 'u-reviewer' },
        mockAdminUser,
      );

      expect(mockQuestionService.assignFeedbackReviewerManually).toHaveBeenCalledWith('q-123', 'u-reviewer', undefined);
      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalled();
      expect(res).toEqual({ success: true, message: 'Feedback reviewer assigned successfully' });
    });

    it('should support reassigning reviewer with round index', async () => {
      mockQuestionService.getQuestionDataById.mockResolvedValue({ question: 'How to grow wheat?' });
      mockQuestionService.getFeedbackTimeline.mockResolvedValue({ reviews: [{ index: 0, reviewerName: 'Old Reviewer' }] });
      mockUserService.getUserById.mockResolvedValue({ _id: 'u-new', firstName: 'Jane', lastName: 'Smith' });
      mockQuestionService.assignFeedbackReviewerManually.mockResolvedValue(true);

      const res = await controller.assignFeedbackReviewerManually(
        { questionId: 'q-123' } as any,
        { userId: 'u-new', index: 0 },
        mockAdminUser,
      );

      expect(mockQuestionService.assignFeedbackReviewerManually).toHaveBeenCalledWith('q-123', 'u-new', 0);
      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalled();
      expect(res).toEqual({ success: true, message: 'Feedback reviewer reassigned successfully' });
    });

    it('should reject if user is tester', async () => {
      await expect(
        controller.assignFeedbackReviewerManually(
          { questionId: 'q-123' } as any,
          { userId: 'u-1' },
          mockTesterUser,
        ),
      ).rejects.toThrow(ForbiddenError);
    });

    it('should reject if user is expert', async () => {
      await expect(
        controller.assignFeedbackReviewerManually(
          { questionId: 'q-123' } as any,
          { userId: 'u-1' },
          mockExpertUser,
        ),
      ).rejects.toThrow(ForbiddenError);
    });

    it('should reject if userId is missing', async () => {
      await expect(
        controller.assignFeedbackReviewerManually(
          { questionId: 'q-123' } as any,
          {} as any,
          mockAdminUser,
        ),
      ).rejects.toThrow(BadRequestError);
    });

    it('should record audit trail on service error', async () => {
      mockQuestionService.getQuestionDataById.mockResolvedValue({ question: 'Test' });
      mockQuestionService.getFeedbackTimeline.mockResolvedValue({ reviews: [] });
      mockUserService.getUserById.mockResolvedValue({ _id: 'u-1' });
      mockQuestionService.assignFeedbackReviewerManually.mockRejectedValue(new Error('DB failure'));

      await expect(
        controller.assignFeedbackReviewerManually(
          { questionId: 'q-123' } as any,
          { userId: 'u-1' },
          mockAdminUser,
        ),
      ).rejects.toThrow(BadRequestError);

      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalled();
    });
  });

  describe('removeFeedbackReviewer', () => {
    it('should remove feedback reviewer round and audit trail', async () => {
      mockQuestionService.getQuestionDataById.mockResolvedValue({ question: 'Test' });
      mockQuestionService.getFeedbackTimeline.mockResolvedValue({ reviews: [{ index: 0, reviewerName: 'John' }] });
      mockQuestionService.removeFeedbackReviewer.mockResolvedValue(true);

      const res = await controller.removeFeedbackReviewer(
        { questionId: 'q-123' } as any,
        { index: 0 },
        mockAdminUser,
      );

      expect(mockQuestionService.removeFeedbackReviewer).toHaveBeenCalledWith('q-123', 0);
      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalled();
      expect(res).toEqual({ success: true, message: 'Feedback reviewer removed successfully' });
    });

    it('should reject if index is missing', async () => {
      await expect(
        controller.removeFeedbackReviewer(
          { questionId: 'q-123' } as any,
          {} as any,
          mockAdminUser,
        ),
      ).rejects.toThrow(BadRequestError);
    });
  });

  describe('handleFeedbackAction', () => {
    it('should handle accept feedback action', async () => {
      mockQuestionService.handleFeedbackAction.mockResolvedValue({ success: true });

      const res = await controller.handleFeedbackAction(
        'q-123',
        'fb-123',
        { action: 'accept', reason: 'Valid point', source: 'WEB_APPLICATION' },
        mockAdminUser,
      );

      expect(mockQuestionService.handleFeedbackAction).toHaveBeenCalledWith(
        'q-123',
        'fb-123',
        'accept',
        'Valid point',
        mockAdminUser._id.toString(),
        'WEB_APPLICATION',
      );
      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalled();
      expect(res).toEqual({ success: true });
    });

    it('should log failed audit trail when action throws', async () => {
      mockQuestionService.handleFeedbackAction.mockRejectedValue(new Error('Action failed'));

      await expect(
        controller.handleFeedbackAction(
          'q-123',
          'fb-123',
          { action: 'reject', reason: 'Invalid', source: 'DATASET' },
          mockAdminUser,
        ),
      ).rejects.toThrow('Action failed');

      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalled();
    });
  });

  describe('handleUpdateFeedbackStatus', () => {
    it('should update feedback status with source', async () => {
      mockQuestionService.handleFeedbackStatusUpdate.mockResolvedValue({ updated: 3 });

      const res = await controller.handleUpdateFeedbackStatus('q-123', { source: 'PAE_Validation' });
      expect(mockQuestionService.handleFeedbackStatusUpdate).toHaveBeenCalledWith('q-123', 'PAE_Validation');
      expect(res).toEqual({ updated: 3 });
    });
  });
});
