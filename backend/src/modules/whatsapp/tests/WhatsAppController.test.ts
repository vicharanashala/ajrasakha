import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { WhatsAppController } from '../controllers/WhatsAppController.js';
import { ForbiddenError } from 'routing-controllers';
import { ObjectId } from 'mongodb';

describe('WhatsAppController', () => {
  let controller: WhatsAppController;
  let mockWhatsAppService: any;
  const mockUser: any = {
    _id: new ObjectId('64b1f28b7e21c82f2c123456'),
    email: 'admin@example.com',
    role: 'admin',
  };
  const mockTesterUser: any = {
    _id: new ObjectId('64b1f28b7e21c82f2c123457'),
    email: 'tester@example.com',
    role: 'tester',
  };

  beforeEach(() => {
    mockWhatsAppService = {
      getThreads: vi.fn(),
      getThreadDetails: vi.fn(),
      sendMessage: vi.fn(),
      getInactiveUsers: vi.fn(),
      getUniqueUsers: vi.fn(),
      getAllUsers: vi.fn(),
    };

    controller = new WhatsAppController(mockWhatsAppService);
  });

  describe('getThreads', () => {
    it('should return thread list from service', async () => {
      const mockThreads = [{ id: 'thread-1', messages: 10 }];
      mockWhatsAppService.getThreads.mockResolvedValue(mockThreads);

      const res = await controller.getThreads();
      expect(mockWhatsAppService.getThreads).toHaveBeenCalled();
      expect(res).toEqual(mockThreads);
    });
  });

  describe('getThreadDetails', () => {
    it('should return thread details for given id and date', async () => {
      const mockDetails = { threadId: 'thread-1', date: '2025-01-01', messages: [] };
      mockWhatsAppService.getThreadDetails.mockResolvedValue(mockDetails);

      const res = await controller.getThreadDetails('thread-1', '2025-01-01');
      expect(mockWhatsAppService.getThreadDetails).toHaveBeenCalledWith('thread-1', '2025-01-01');
      expect(res).toEqual(mockDetails);
    });
  });

  describe('sendMessage', () => {
    it('should successfully send message when user is not a tester', async () => {
      mockWhatsAppService.sendMessage.mockResolvedValue({ success: true });

      const res = await controller.sendMessage(
        { phoneNumber: '+919876543210', messageText: 'Hello farmer' },
        mockUser,
      );

      expect(mockWhatsAppService.sendMessage).toHaveBeenCalledWith(
        mockUser._id.toString(),
        '+919876543210',
        'Hello farmer',
      );
      expect(res).toEqual({ success: true, message: 'Message sent successfully' });
    });

    it('should reject when user is a tester', async () => {
      await expect(
        controller.sendMessage(
          { phoneNumber: '+919876543210', messageText: 'Test text' },
          mockTesterUser,
        ),
      ).rejects.toThrow(ForbiddenError);

      expect(mockWhatsAppService.sendMessage).not.toHaveBeenCalled();
    });
  });

  describe('fetxhInactiveUsers', () => {
    it('should filter users inactive for more than 3 days and return paginated result', async () => {
      const now = Date.now();
      const fourDaysAgo = new Date(now - 4 * 24 * 60 * 60 * 1000).toISOString();
      const oneDayAgo = new Date(now - 1 * 24 * 60 * 60 * 1000).toISOString();

      mockWhatsAppService.getInactiveUsers.mockResolvedValue({
        data: [
          { phoneNo: '111', lastMessageAt: fourDaysAgo },
          { phoneNo: '222', lastMessageAt: oneDayAgo }, // active recently, should be filtered out
          { phoneNo: '333', lastMessageAt: fourDaysAgo },
        ],
      });

      const res = await controller.fetxhInactiveUsers(1, 2);
      expect(mockWhatsAppService.getInactiveUsers).toHaveBeenCalledWith(0, 2);
      expect(res.users).toHaveLength(2);
      expect(res.users.map((u: any) => u.phoneNo)).toEqual(['111', '333']);
      expect(res.pagination).toEqual({
        page: 1,
        limit: 2,
        total: 2,
        totalPages: 1,
        hasNextPage: false,
        hasPrevPage: false,
      });
    });
  });

  describe('fetchUnqiueWhatsAppUsers', () => {
    it('should return unique users from service', async () => {
      const mockUnique = [{ phoneNo: '111' }, { phoneNo: '222' }];
      mockWhatsAppService.getUniqueUsers.mockResolvedValue(mockUnique);

      const res = await controller.fetchUnqiueWhatsAppUsers();
      expect(mockWhatsAppService.getUniqueUsers).toHaveBeenCalled();
      expect(res).toEqual(mockUnique);
    });
  });

  describe('fetchAllWhatsAppUsers', () => {
    it('should return users from service when successful', async () => {
      const mockUsers = [{ phoneNo: '111', name: 'User 1' }];
      mockWhatsAppService.getAllUsers.mockResolvedValue({ data: mockUsers });

      const res = await controller.fetchAllWhatsAppUsers();
      expect(res).toEqual({ users: mockUsers });
    });

    it('should fallback to empty list when service throws', async () => {
      mockWhatsAppService.getAllUsers.mockRejectedValue(new Error('Network error'));

      const res = await controller.fetchAllWhatsAppUsers();
      expect(res).toEqual({ users: [] });
    });
  });
});
