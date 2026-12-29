import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { RequestController } from '../controllers/RequestController.js';
import { ForbiddenError } from 'routing-controllers';
import { ObjectId } from 'mongodb';

describe('RequestController', () => {
  let controller: RequestController;
  let mockRequestService: any;
  let mockAuditTrailsService: any;

  const mockUser: any = {
    _id: new ObjectId('64b1f28b7e21c82f2c123456'),
    firstName: 'Admin',
    lastName: 'User',
    email: 'admin@example.com',
    role: 'moderator',
  };

  const mockTesterUser: any = {
    _id: new ObjectId('64b1f28b7e21c82f2c123457'),
    email: 'tester@example.com',
    role: 'tester',
  };

  beforeEach(() => {
    mockRequestService = {
      createRequest: vi.fn(),
      getAllRequests: vi.fn(),
      getRequestDiff: vi.fn(),
      getRequestStatusById: vi.fn(),
      updateStatus: vi.fn(),
    };

    mockAuditTrailsService = {
      createAuditTrail: vi.fn(),
    };

    controller = new RequestController(
      mockRequestService,
      mockAuditTrailsService,
    );
  });

  describe('create', () => {
    it('should create a request successfully', async () => {
      const mockRequest = { _id: 'req-1', status: 'pending' };
      mockRequestService.createRequest.mockResolvedValue(mockRequest);

      const body = {
        questionId: 'q-1',
        type: 'FLAG' as any,
        description: 'Incorrect pesticide dosage',
      };

      const res = await controller.create(body as any, mockUser);
      expect(mockRequestService.createRequest).toHaveBeenCalledWith(body, mockUser._id.toString());
      expect(res).toEqual(mockRequest);
    });
  });

  describe('getAll', () => {
    it('should retrieve all requests with pagination and filters', async () => {
      const mockResult = {
        requests: [{ _id: 'req-1' } as any],
        totalPages: 1,
        totalCount: 1,
      };
      mockRequestService.getAllRequests.mockResolvedValue(mockResult);

      const query = { page: 1, limit: 10, status: 'pending' } as any;
      const res = await controller.getAll(mockUser, query);

      expect(mockRequestService.getAllRequests).toHaveBeenCalledWith(
        mockUser._id.toString(),
        query,
      );
      expect(res).toEqual(mockResult);
    });
  });

  describe('getRequestDiff', () => {
    it('should retrieve request diff details', async () => {
      const mockDiff = {
        currentDoc: { answer: 'New' },
        existingDoc: { answer: 'Old' },
        responses: [],
      };
      mockRequestService.getRequestDiff.mockResolvedValue(mockDiff);

      const res = await controller.getRequestDiff({ requestId: 'req-1' }, mockUser);
      expect(mockRequestService.getRequestDiff).toHaveBeenCalledWith(
        mockUser._id.toString(),
        'req-1',
      );
      expect(res).toEqual(mockDiff);
    });
  });

  describe('updateStatus', () => {
    it('should update request status and record audit trail on success', async () => {
      mockRequestService.getRequestStatusById.mockResolvedValue('pending');
      const mockResponse = { _id: 'resp-1', status: 'approved' };
      mockRequestService.updateStatus.mockResolvedValue(mockResponse);

      const res = await controller.updateStatus(
        { requestId: 'req-1' },
        { status: 'approved' as any, response: 'Looks good' },
        mockUser,
      );

      expect(mockRequestService.getRequestStatusById).toHaveBeenCalledWith('req-1');
      expect(mockRequestService.updateStatus).toHaveBeenCalledWith(
        'req-1',
        'approved',
        'Looks good',
        mockUser._id.toString(),
      );
      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalled();
      expect(res).toEqual(mockResponse);
    });

    it('should reject when user is a tester', async () => {
      await expect(
        controller.updateStatus(
          { requestId: 'req-1' },
          { status: 'approved' as any, response: 'Test' },
          mockTesterUser,
        ),
      ).rejects.toThrow(ForbiddenError);

      expect(mockRequestService.updateStatus).not.toHaveBeenCalled();
    });

    it('should record failed audit trail when update throws', async () => {
      mockRequestService.getRequestStatusById.mockResolvedValue('pending');
      mockRequestService.updateStatus.mockRejectedValue(new Error('Update failed'));

      await expect(
        controller.updateStatus(
          { requestId: 'req-1' },
          { status: 'rejected' as any, response: 'Invalid' },
          mockUser,
        ),
      ).rejects.toThrow('Update failed');

      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalled();
    });
  });
});
