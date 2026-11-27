import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QuestionAllocationController } from '../controllers/QuestionAllocationController.js';
import { AuditAction, AuditCategory, OutComeStatus } from '#root/modules/auditTrails/interfaces/IAuditTrails.js';

describe('QuestionAllocationController - Single-Ownership Allocation & Queue Management', () => {
  let controller: QuestionAllocationController;
  let mockQuestionService: any;
  let mockUserService: any;
  let mockAuditTrailsService: any;

  const mockAdminUser = {
    _id: '664f00000000000000000010',
    role: 'admin',
    email: 'admin@ajrasakha.org',
    firstName: 'Admin',
    lastName: 'Officer',
    isTester: false,
    isTrainingUser: false,
  };

  const mockModeratorUser = {
    _id: '664f00000000000000000011',
    role: 'moderator',
    email: 'mod@ajrasakha.org',
    firstName: 'Moderator',
    lastName: 'Lead',
    isTester: false,
    isTrainingUser: false,
  };

  const mockExpertUser = {
    _id: '664f00000000000000000012',
    role: 'expert',
    email: 'expert@ajrasakha.org',
    firstName: 'Senior',
    lastName: 'Agronomist',
    isTester: false,
  };

  const mockTesterUser = {
    _id: '664f00000000000000000013',
    role: 'tester',
    email: 'tester@ajrasakha.org',
    firstName: 'QA',
    lastName: 'Tester',
    isTester: true,
  };

  beforeEach(() => {
    vi.clearAllMocks();

    mockQuestionService = {
      getQueueDetails: vi.fn().mockResolvedValue({
        authorQueue: 12,
        moderatorQueue: 5,
        auditorQueue: 2,
        unassigned: 8,
      }),
      getRoleAssigneeDashboard: vi.fn().mockResolvedValue({
        assignedCount: 15,
        submittedCount: 20,
        questions: [],
        totalPages: 1,
        totalCount: 35,
      }),
      getQuestionDataById: vi.fn().mockResolvedValue({
        _id: 'q_100',
        question: 'Paddy blast symptoms',
        text: 'Paddy blast symptoms',
        moderatorId: '664f00000000000000000011',
        isAutoAllocate: false,
      }),
      toggleAutoAllocate: vi.fn().mockResolvedValue({
        message: 'Auto allocation toggled successfully',
        data: [],
      }),
      updateQuestion: vi.fn().mockResolvedValue({ success: true }),
      changeQuestionModerator: vi.fn().mockResolvedValue(true),
      removeQuestionModerator: vi.fn().mockResolvedValue(true),
      allocateExperts: vi.fn().mockResolvedValue({
        questionId: 'q_100',
        assigned: ['exp_1', 'exp_2', 'exp_3'],
      }),
      removeAllocation: vi.fn().mockResolvedValue({ success: true }),
      balanceWorkload: vi.fn().mockResolvedValue({
        message: 'Success',
        expertsInvolved: 2,
        submissionsProcessed: 7,
      }),
      replaceQueueExpert: vi.fn().mockResolvedValue({
        _id: 'sub_1',
        questionId: 'q_100',
        expertId: 'exp_99',
      }),
      reAllocateSelectedQuestions: vi.fn().mockResolvedValue({
        success: true,
        transferred: 3,
      }),
      reallocateTimeBound: vi.fn().mockResolvedValue({ reallocated: 4 }),
      reallocateManual: vi.fn().mockResolvedValue({ success: true }),
      reallocateManualQueue: vi.fn().mockResolvedValue({ allocatedCount: 2 }),
    };

    mockUserService = {
      getUserById: vi.fn().mockResolvedValue(mockExpertUser),
      getUsersByIds: vi.fn().mockResolvedValue([mockExpertUser]),
    };

    mockAuditTrailsService = {
      createAuditTrail: vi.fn().mockResolvedValue({ _id: 'audit_alloc_01' }),
    };

    controller = new QuestionAllocationController(
      mockQuestionService,
      mockUserService,
      mockAuditTrailsService
    );
  });

  // =========================================================================
  // 1. QUEUE STATUS & DASHBOARD TELEMETRY
  // =========================================================================
  describe('Queue Details & Role Dashboards', () => {
    it('SC-ALLOC-001: getQueueDetails returns workload counts across queues', async () => {
      const res = await controller.getQueueDetails(mockAdminUser as any, {});
      expect(res.success).toBe(true);
      expect(res.data).toHaveProperty('authorQueue', 12);
      expect(res.data).toHaveProperty('moderatorQueue', 5);
      expect(mockQuestionService.getQueueDetails).toHaveBeenCalled();
    });

    it('SC-ALLOC-002: getRoleDashboard returns aggregated reviewer metrics', async () => {
      const res = await controller.getRoleDashboard(mockModeratorUser as any, {});
      expect(res.assignedCount).toBe(15);
      expect(mockQuestionService.getRoleAssigneeDashboard).toHaveBeenCalled();
    });
  });

  // =========================================================================
  // 2. TOGGLES & AUTO-ALLOCATION ENGINE
  // =========================================================================
  describe('Auto-Allocation Controls', () => {
    it('SC-ALLOC-003: toggleAutoAllocate toggles question queue automation', async () => {
      const res = await controller.toggleAutoAllocate(
        { questionId: 'q_100' } as any,
        mockModeratorUser as any
      );
      expect(res).toBe('Auto allocation toggled successfully');
      expect(mockQuestionService.toggleAutoAllocate).toHaveBeenCalledWith('q_100');
    });

    it('SC-ALLOC-004: toggleRoleAllocation updates role queue auto-allocation', async () => {
      const res = await controller.toggleRoleAllocation(
        { questionId: 'q_100' } as any,
        { role: 'gate_keeper', enabled: true },
        mockModeratorUser as any
      );
      expect(res.success).toBe(true);
      expect(res.message).toContain('auto-allocation turned on');
      expect(mockQuestionService.updateQuestion).toHaveBeenCalledWith(
        'q_100',
        { autoAllocateGateKeeper: true }
      );
    });
  });

  // =========================================================================
  // 3. EXPERT ALLOCATION & 3-LEVEL ASSIGNMENT
  // =========================================================================
  describe('Expert Allocation & Reallocation', () => {
    it('SC-ALLOC-005: allocateExperts assigns 3-level peer review experts with audit trail', async () => {
      const params = { questionId: 'q_100' };
      const body = {
        experts: ['exp_1', 'exp_2', 'exp_3'],
      };

      const res = await controller.allocateExperts(
        params as any,
        body as any,
        mockModeratorUser as any
      );
      expect(res.assigned).toHaveLength(3);
      expect(mockQuestionService.allocateExperts).toHaveBeenCalledWith(
        mockModeratorUser._id,
        'q_100',
        body.experts
      );
      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalledWith(
        expect.objectContaining({
          category: AuditCategory.EXPERTS_CATEGORY,
          action: AuditAction.SELECT_EXPERT,
          outcome: expect.objectContaining({ status: OutComeStatus.SUCCESS }),
        })
      );
    });

    it('EC-ALLOC-001 [EDGE CASE]: allocateExperts blocks tester users via verifyNotTester', async () => {
      const params = { questionId: 'q_100' };
      const body = { experts: ['exp_1'] };
      await expect(
        controller.allocateExperts(params as any, body as any, mockTesterUser as any)
      ).rejects.toThrow();
      expect(mockQuestionService.allocateExperts).not.toHaveBeenCalled();
    });

    it('SC-ALLOC-006: replaceQueueExpert replaces an expert at a specific review level', async () => {
      const params = { questionId: 'q_100' };
      const body = {
        levelIndex: 0,
        newExpertId: 'exp_99',
        isAuthor: false,
        reasonForChange: 'Prior expert on field survey leave',
      };

      const res = await controller.replaceQueueExpert(
        params as any,
        body as any,
        mockModeratorUser as any
      );
      expect(res._id).toBe('sub_1');
      expect(mockQuestionService.replaceQueueExpert).toHaveBeenCalledWith(
        mockModeratorUser._id,
        'q_100',
        1,
        'exp_99',
        false,
        'Prior expert on field survey leave'
      );
    });

    it('EC-ALLOC-002 [EDGE CASE]: replaceQueueExpert blocks tester accounts', async () => {
      const params = { questionId: 'q_100' };
      const body = { levelIndex: 0, newExpertId: 'exp_1', isAuthor: false, reasonForChange: 'test' };
      await expect(
        controller.replaceQueueExpert(params as any, body as any, mockTesterUser as any)
      ).rejects.toThrow();
    });

    it('SC-ALLOC-007: reAllocateLessWorkload rebalances questions across available experts', async () => {
      const res = await controller.reAllocateLessWorkload(mockAdminUser as any, 'time_bound');
      expect(res.submissionsProcessed).toBe(7);
      expect(mockQuestionService.balanceWorkload).toHaveBeenCalledWith(undefined, 'time_bound');
    });
  });

  // =========================================================================
  // 4. MODERATOR ASSIGNMENT LIFECYCLE
  // =========================================================================
  describe('Moderator Change & Removal', () => {
    it('SC-ALLOC-008: changeModerator transfers queue ownership and records audit log', async () => {
      const params = { questionId: 'q_100' };
      const body = { moderatorId: '664f00000000000000000010' };
      const res = await controller.changeModerator(
        params as any,
        body as any,
        mockAdminUser as any
      );
      expect(res.success).toBe(true);
      expect(mockQuestionService.changeQuestionModerator).toHaveBeenCalledWith('q_100', body.moderatorId);
    });

    it('SC-ALLOC-009: removeModerator detaches moderator from question queue', async () => {
      const params = { questionId: 'q_100' };
      const res = await controller.removeModerator(params as any, mockAdminUser as any);
      expect(res.success).toBe(true);
      expect(mockQuestionService.removeQuestionModerator).toHaveBeenCalledWith('q_100');
    });

    it('EC-ALLOC-003 [EDGE CASE]: changeModerator blocks tester users', async () => {
      const params = { questionId: 'q_100' };
      const body = { moderatorId: 'mod_2' };
      await expect(
        controller.changeModerator(params as any, body as any, mockTesterUser as any)
      ).rejects.toThrow();
      expect(mockQuestionService.changeQuestionModerator).not.toHaveBeenCalled();
    });
  });
});
