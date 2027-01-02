import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ReRouteController } from '../controllers/ReRouteController.js';

describe('ReRouteController - Multi-Domain Expert Re-Routing Engine Suite', () => {
  let controller: ReRouteController;
  let mockReRouteService: any;
  let mockUserService: any;
  let mockAuditTrailsService: any;

  const mockModerator = {
    _id: '664f00000000000000000090',
    role: 'moderator',
    email: 'mod@ajrasakha.org',
    firstName: 'Routing',
    lastName: 'Lead',
    isTester: false,
  };

  const mockTester = {
    _id: '664f00000000000000000091',
    role: 'tester',
    isTester: true,
  };

  beforeEach(() => {
    vi.clearAllMocks();

    mockReRouteService = {
      addrerouteAnswer: vi.fn().mockResolvedValue(true),
      getAllocatedQuestions: vi.fn().mockResolvedValue([]),
      moderatorRejectReRoute: vi.fn().mockResolvedValue({ success: true }),
    };

    mockUserService = {
      getUserById: vi.fn().mockResolvedValue({
        firstName: 'Horticulture',
        lastName: 'Specialist',
        email: 'hort@ajrasakha.org',
        role: 'expert',
      }),
    };

    mockAuditTrailsService = {
      createAuditTrail: vi.fn().mockResolvedValue({ _id: 'audit_reroute_01' }),
    };

    controller = new ReRouteController(
      mockReRouteService,
      mockUserService as any,
      mockAuditTrailsService
    );
  });

  it('SC-ROUTE-001: allocateReRouteExperts transfers question to alternate domain specialist', async () => {
    const params = { questionId: 'q_100' };
    const body = {
      answerId: 'ans_101',
      expertId: 'exp_horticulture_55',
      moderatorId: '664f00000000000000000090',
      comment: 'Re-routing for horticulture review',
      status: 'pending' as any,
    };

    const res = await controller.allocateExperts(params as any, body as any, mockModerator as any);
    expect(res).toEqual({ message: 'Re routed succesfully' });
    expect(mockReRouteService.addrerouteAnswer).toHaveBeenCalledWith(
      'q_100',
      'exp_horticulture_55',
      'ans_101',
      '664f00000000000000000090',
      'Re-routing for horticulture review',
      'pending'
    );
  });

  it('EC-ROUTE-001 [EDGE CASE]: allocateReRouteExperts blocks tester accounts via verifyNotTester', async () => {
    const params = { questionId: 'q_100' };
    const body = {
      answerId: 'ans_101',
      expertId: 'exp_1',
      moderatorId: 'mod_1',
      comment: 'test',
      status: 'pending' as any,
    };
    await expect(controller.allocateExperts(params as any, body as any, mockTester as any)).rejects.toThrow();
    expect(mockReRouteService.addrerouteAnswer).not.toHaveBeenCalled();
  });
});
