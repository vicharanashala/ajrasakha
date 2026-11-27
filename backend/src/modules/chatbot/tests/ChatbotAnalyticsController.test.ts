import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ChatbotAnalyticsController } from '../controllers/ChatbotAnalyticsController.js';
import { ForbiddenError } from 'routing-controllers';
import { ObjectId } from 'mongodb';

describe('ChatbotAnalyticsController', () => {
  let controller: ChatbotAnalyticsController;
  let mockChatbotService: any;
  let mockAuditTrailsService: any;

  const mockAdminUser: any = {
    _id: new ObjectId('64b1f28b7e21c82f2c123456'),
    email: 'admin@example.com',
    role: 'admin',
  };

  const mockCoordinatorUser: any = {
    _id: new ObjectId('64b1f28b7e21c82f2c123457'),
    email: 'coord@example.com',
    role: 'coordinator',
  };

  beforeEach(() => {
    mockChatbotService = {
      getDashboard: vi.fn(),
      getFeedbackUsers: vi.fn(),
      getQueryAnalytics: vi.fn(),
      getUserProfile: vi.fn(),
      getDistrictWiseAnalytics: vi.fn(),
      getStateWiseAnalytics: vi.fn(),
    };

    mockAuditTrailsService = {
      createAuditTrail: vi.fn(),
    };

    controller = new ChatbotAnalyticsController(
      mockChatbotService,
      mockAuditTrailsService,
    );
  });

  describe('getDashboard', () => {
    it('should return dashboard data for valid query', async () => {
      const mockDashboard = { kpis: {}, charts: {} };
      mockChatbotService.getDashboard.mockResolvedValue(mockDashboard);

      const query = {
        days: 30,
        source: 'annam',
        userType: 'all',
        startTime: '2025-01-01',
        endTime: '2025-01-31',
        coordinatorId: 'coord-1',
      } as any;

      const res = await controller.getDashboard(query);
      expect(mockChatbotService.getDashboard).toHaveBeenCalledWith(
        30,
        'annam',
        'all',
        '2025-01-01',
        '2025-01-31',
        undefined,
        'coord-1',
      );
      expect(res).toEqual(mockDashboard);
    });
  });

  describe('getFeedbackUsers', () => {
    it('should return paginated feedback users', async () => {
      const mockResult = { users: [], total: 0 };
      mockChatbotService.getFeedbackUsers.mockResolvedValue(mockResult);

      const query = {
        source: 'annam',
        page: 1,
        limit: 10,
        search: 'pest',
        sortBy: 'date',
        sortOrder: 'desc',
        userType: 'all',
        rating: 5,
        tag: 'helpful',
      } as any;

      const res = await controller.getFeedbackUsers(query);
      expect(mockChatbotService.getFeedbackUsers).toHaveBeenCalledWith(
        'annam',
        1,
        10,
        'pest',
        'date',
        'desc',
        'all',
        5,
        'helpful',
      );
      expect(res).toEqual(mockResult);
    });
  });

  describe('getQueryAnalytics', () => {
    it('should return query analytics for specified period', async () => {
      const mockResult = { items: [] };
      mockChatbotService.getQueryAnalytics.mockResolvedValue(mockResult);

      const query = {
        period: 'monthly',
        month: 5,
        year: 2025,
        page: 1,
        limit: 20,
        source: 'annam',
        userType: 'farmer',
      } as any;

      const res = await controller.getQueryAnalytics(query);
      expect(mockChatbotService.getQueryAnalytics).toHaveBeenCalledWith('monthly', {
        month: 5,
        year: 2025,
        page: 1,
        limit: 20,
        source: 'annam',
        userType: 'farmer',
      });
      expect(res).toEqual(mockResult);
    });
  });

  describe('coordinator authorization helper (assertCoordinatorOwnDashboard)', () => {
    it('should allow admin without checking email', async () => {
      // Calling internal private method via prototype or testing via public methods that call it
      // Let's test the helper method directly
      await expect(
        (controller as any).assertCoordinatorOwnDashboard('user-1', mockAdminUser),
      ).resolves.toBeUndefined();
      expect(mockChatbotService.getUserProfile).not.toHaveBeenCalled();
    });

    it('should allow coordinator if profile email matches currentUser', async () => {
      mockChatbotService.getUserProfile.mockResolvedValue({ email: 'coord@example.com' });

      await expect(
        (controller as any).assertCoordinatorOwnDashboard('user-1', mockCoordinatorUser),
      ).resolves.toBeUndefined();
    });

    it('should throw ForbiddenError if coordinator manages different email profile', async () => {
      mockChatbotService.getUserProfile.mockResolvedValue({ email: 'other@example.com' });

      await expect(
        (controller as any).assertCoordinatorOwnDashboard('user-1', mockCoordinatorUser),
      ).rejects.toThrow(ForbiddenError);
    });
  });
});
