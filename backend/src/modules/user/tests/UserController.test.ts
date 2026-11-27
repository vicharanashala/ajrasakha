import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ForbiddenError, NotFoundError } from 'routing-controllers';
import { UserController } from '../controllers/UserController.js';
import { AuditAction, AuditCategory, OutComeStatus } from '#root/modules/auditTrails/interfaces/IAuditTrails.js';

describe('UserController - 11 System Roles Hierarchy & Security Guardrails Suite', () => {
  let controller: UserController;
  let mockUserService: any;
  let mockChatbotService: any;
  let mockAuditTrailsService: any;
  let mockQuestionService: any;

  const mockAdminUser = {
    _id: '664f00000000000000000030',
    role: 'admin',
    email: 'admin@ajrasakha.org',
    firstName: 'Super',
    lastName: 'Admin',
    isTester: false,
  };

  const mockTargetUser = {
    _id: '664f00000000000000000031',
    role: 'reviewer',
    email: 'reviewer@ajrasakha.org',
    firstName: 'Agronomist',
    lastName: 'Sharma',
    isTester: false,
    mobile: '9876543210',
    university: 'UAS Dharwad',
  };

  const mockAnotherAdminUser = {
    _id: '664f00000000000000000032',
    role: 'admin',
    email: 'peer.admin@ajrasakha.org',
    firstName: 'Peer',
    lastName: 'Administrator',
    isTester: false,
  };

  const mockTesterUser = {
    _id: '664f00000000000000000033',
    role: 'tester',
    email: 'tester@ajrasakha.org',
    firstName: 'Test',
    lastName: 'User',
    isTester: true,
  };

  beforeEach(() => {
    vi.clearAllMocks();

    mockUserService = {
      getUserById: vi.fn().mockResolvedValue(mockTargetUser),
      getUserReviewLevel: vi.fn().mockResolvedValue({ level: 'L2', accuracy: 98.4, totalReviews: 140 }),
      adminEditUser: vi.fn().mockResolvedValue({
        ...mockTargetUser,
        firstName: 'Updated-Agronomist',
      }),
      getAllUsers: vi.fn().mockResolvedValue({ users: [mockTargetUser], total: 1 }),
      blockUnblockUser: vi.fn().mockResolvedValue({ ...mockTargetUser, isBlocked: true }),
      toggleUserRole: vi.fn().mockResolvedValue({ ...mockTargetUser, role: 'moderator' }),
    };

    mockChatbotService = {
      getUserSessions: vi.fn().mockResolvedValue([]),
    };

    mockAuditTrailsService = {
      createAuditTrail: vi.fn().mockResolvedValue({ _id: 'audit_user_01' }),
    };

    mockQuestionService = {
      getUserQuestionMetrics: vi.fn().mockResolvedValue({ assigned: 10 }),
    };

    controller = new UserController(
      mockUserService,
      mockChatbotService,
      mockAuditTrailsService,
      mockQuestionService
    );
  });

  // =========================================================================
  // 1. SELF-SERVICE & PROFILE ENDPOINTS
  // =========================================================================
  describe('User Profile & Review Metrics', () => {
    it('SC-USR-001: getUserById (/me) returns current authenticated user profile', async () => {
      const res = await controller.getUserById(mockTargetUser as any);
      expect(res._id).toBe(mockTargetUser._id);
      expect(mockUserService.getUserById).toHaveBeenCalledWith(mockTargetUser._id);
    });

    it('EC-USR-001 [EDGE CASE]: getUserById throws NotFoundError if user not in DB', async () => {
      mockUserService.getUserById.mockResolvedValueOnce(null);
      await expect(controller.getUserById(mockTargetUser as any)).rejects.toThrow(NotFoundError);
    });

    it('SC-USR-002: getUserReviewLevel retrieves review metrics and accuracy score', async () => {
      const res = await controller.getUserReviewLevel(mockTargetUser as any, {} as any);
      expect(res).toEqual({ level: 'L2', accuracy: 98.4, totalReviews: 140 });
    });

    it('EC-USR-002 [EDGE CASE]: getUserReviewLevel throws NotFoundError when stats missing', async () => {
      mockUserService.getUserReviewLevel.mockResolvedValueOnce(null);
      await expect(controller.getUserReviewLevel(mockTargetUser as any, {} as any)).rejects.toThrow(
        NotFoundError
      );
    });
  });

  // =========================================================================
  // 2. ADMIN USER MANAGEMENT & PRIVILEGE BOUNDARIES
  // =========================================================================
  describe('Admin Edit & Privilege Boundaries', () => {
    it('SC-USR-003: Admin edits user and writes EDIT_USER audit trail with before/after changes', async () => {
      const body = { firstName: 'Updated-Agronomist' };
      const res = await controller.adminEditUser(mockTargetUser._id, body as any, mockAdminUser as any);
      expect(res.firstName).toBe('Updated-Agronomist');
      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalledWith(
        expect.objectContaining({
          category: AuditCategory.USER_MANAGEMENT,
          action: AuditAction.EDIT_USER,
          outcome: expect.objectContaining({ status: OutComeStatus.SUCCESS }),
        })
      );
    });

    it('EC-USR-003 [EDGE CASE]: adminEditUser blocks tester account via verifyNotTester', async () => {
      await expect(
        controller.adminEditUser(mockTargetUser._id, {} as any, mockTesterUser as any)
      ).rejects.toThrow();
      expect(mockUserService.adminEditUser).not.toHaveBeenCalled();
    });

    it('EC-USR-004 [EDGE CASE]: Non-admin role cannot invoke adminEditUser (ForbiddenError)', async () => {
      await expect(
        controller.adminEditUser(mockTargetUser._id, {} as any, mockTargetUser as any)
      ).rejects.toThrow(ForbiddenError);
    });

    it('EC-USR-005 [EDGE CASE]: adminEditUser throws NotFoundError if target user ID does not exist', async () => {
      mockUserService.getUserById.mockResolvedValueOnce(null);
      await expect(
        controller.adminEditUser('non_existent_id', {} as any, mockAdminUser as any)
      ).rejects.toThrow(NotFoundError);
    });

    it('EC-USR-006 [CRITICAL PRIVILEGE BOUNDARY]: Admin is strictly prevented from editing another Admin', async () => {
      mockUserService.getUserById.mockResolvedValueOnce(mockAnotherAdminUser);
      await expect(
        controller.adminEditUser(mockAnotherAdminUser._id, {} as any, mockAdminUser as any)
      ).rejects.toThrow(ForbiddenError);
      expect(mockUserService.adminEditUser).not.toHaveBeenCalled();
    });

    it('SC-USR-004: getAllUsers handles pagination and multi-filter criteria', async () => {
      const query = { page: 1, limit: 10, role: 'reviewer', isBlocked: 'false' };
      const res = await controller.getAllUsers(mockAdminUser as any, query as any);
      expect(res.users).toHaveLength(1);
      expect(mockUserService.getAllUsers).toHaveBeenCalledWith(
        1,
        10,
        '',
        '',
        '',
        'reviewer',
        false,
        undefined,
        undefined,
        undefined
      );
    });
  });
});
