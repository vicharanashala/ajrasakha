import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ChatbotUserManagementController } from '../controllers/ChatbotUserManagementController.js';
import { BadRequestError } from 'routing-controllers';
import { ObjectId } from 'mongodb';

describe('ChatbotUserManagementController', () => {
  let controller: ChatbotUserManagementController;
  let mockChatbotService: any;
  let mockAuditTrailsService: any;

  const mockAdminUser: any = {
    _id: new ObjectId('64b1f28b7e21c82f2c123456'),
    email: 'admin@example.com',
    role: 'admin',
    firstName: 'Admin',
    lastName: 'User',
  };

  beforeEach(() => {
    mockChatbotService = {
      getGrowth: vi.fn(),
      deleteUser: vi.fn(),
      getUserById: vi.fn(),
    };

    mockAuditTrailsService = {
      createAuditTrail: vi.fn(),
    };

    controller = new ChatbotUserManagementController(
      mockChatbotService,
      mockAuditTrailsService,
    );
  });

  describe('assertStrongPassword (validation tests)', () => {
    it('should validate strong password successfully', () => {
      expect(() =>
        (controller as any).assertStrongPassword('StrongP@ss123'),
      ).not.toThrow();
    });

    it('should reject empty or missing password', () => {
      expect(() => (controller as any).assertStrongPassword('')).toThrow(
        BadRequestError,
      );
      expect(() => (controller as any).assertStrongPassword(undefined)).toThrow(
        BadRequestError,
      );
    });

    it('should reject passwords shorter than 8 characters', () => {
      expect(() => (controller as any).assertStrongPassword('Ab1!xyz')).toThrow(
        'Password must be at least 8 characters',
      );
    });

    it('should reject passwords lacking uppercase letters', () => {
      expect(() => (controller as any).assertStrongPassword('passw0rd!123')).toThrow(
        'Password must contain at least one uppercase letter',
      );
    });

    it('should reject passwords lacking lowercase letters', () => {
      expect(() => (controller as any).assertStrongPassword('PASSW0RD!123')).toThrow(
        'Password must contain at least one lowercase letter',
      );
    });

    it('should reject passwords lacking numbers', () => {
      expect(() => (controller as any).assertStrongPassword('Password!xyz')).toThrow(
        'Password must contain at least one number',
      );
    });

    it('should reject passwords lacking special characters', () => {
      expect(() => (controller as any).assertStrongPassword('Password123')).toThrow(
        'Password must contain at least one special character',
      );
    });
  });

  describe('getGrowth', () => {
    it('should calculate growth using range when no custom dates provided', async () => {
      const mockGrowth = { totalUsers: 100, activeUsers: 80 };
      mockChatbotService.getGrowth.mockResolvedValue(mockGrowth);

      const query = { source: 'annam', userType: 'farmer', range: 30 } as any;
      const res = await controller.getGrowth(query);

      expect(mockChatbotService.getGrowth).toHaveBeenCalledWith(
        'annam',
        'farmer',
        30,
        undefined,
        undefined,
        undefined,
      );
      expect(res).toEqual(mockGrowth);
    });

    it('should calculate growth with valid custom date range', async () => {
      const mockGrowth = { totalUsers: 120 };
      mockChatbotService.getGrowth.mockResolvedValue(mockGrowth);

      const query = {
        source: 'annam',
        userType: 'all',
        startDate: '2025-01-01',
        endDate: '2025-01-31',
      } as any;

      const res = await controller.getGrowth(query);
      expect(mockChatbotService.getGrowth).toHaveBeenCalledWith(
        'annam',
        'all',
        30,
        new Date('2025-01-01'),
        new Date('2025-01-31'),
        undefined,
      );
      expect(res).toEqual(mockGrowth);
    });

    it('should throw when startDate is after endDate', async () => {
      const query = {
        source: 'annam',
        startDate: '2025-02-01',
        endDate: '2025-01-01',
      } as any;

      await expect(controller.getGrowth(query)).rejects.toThrow(
        'startDate cannot be after endDate.',
      );
    });

    it('should throw when date strings are invalid', async () => {
      const query = {
        source: 'annam',
        startDate: 'invalid-date',
        endDate: '2025-01-01',
      } as any;

      await expect(controller.getGrowth(query)).rejects.toThrow(
        'Invalid startDate or endDate.',
      );
    });
  });

  describe('deleteUser', () => {
    it('should delete user and record audit trail on success', async () => {
      mockChatbotService.getUserById.mockResolvedValue({
        _id: new ObjectId('64b1f28b7e21c82f2c999999'),
        name: 'Farmer Joe',
        phoneNo: '+919876543210',
      });
      mockChatbotService.deleteUser.mockResolvedValue(true);

      const res = await controller.deleteUser('u-123', 'annam', mockAdminUser);
      expect(mockChatbotService.getUserById).toHaveBeenCalledWith('u-123', 'annam');
      expect(mockChatbotService.deleteUser).toHaveBeenCalledWith('u-123', 'annam');
      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalled();
    });
  });
});
