import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PerformanceController } from '../controllers/PerformanceController.js';

describe('PerformanceController - Reviewer Analytics & SLA Heatmaps Suite', () => {
  let controller: PerformanceController;
  let mockPerformanceService: any;
  let mockAuditTrailsService: any;

  const mockAdminUser = {
    _id: '664f00000000000000000100',
    role: 'admin',
    email: 'admin@ajrasakha.org',
    isTrainingUser: false,
  };

  beforeEach(() => {
    vi.clearAllMocks();

    mockPerformanceService = {
      getDashboardData: vi.fn().mockResolvedValue({
        data: {
          userRoleOverview: [{ role: 'expert', count: 45 }],
          moderatorApprovalRate: { approved: 92, rejected: 8 },
          expertPerformance: [{ expertId: 'exp_1', accuracyScore: 97.5 }],
        },
      }),
      getHeatMapresults: vi.fn().mockResolvedValue({
        data: [{ hour: 10, count: 5 }],
        total: 1,
      }),
    };

    mockAuditTrailsService = {
      createAuditTrail: vi.fn().mockResolvedValue({ _id: 'audit_perf_01' }),
    };

    controller = new PerformanceController(
      mockPerformanceService,
      mockAuditTrailsService
    );
  });

  it('SC-PERF-001: getDashboard returns reviewer performance breakdown', async () => {
    const query = { timeFrame: '30d' };
    const res = await controller.getDashboardData(query as any, mockAdminUser as any);
    expect(res.userRoleOverview).toHaveLength(1);
    expect(res.moderatorApprovalRate.approved).toBe(92);
    expect(mockPerformanceService.getDashboardData).toHaveBeenCalledWith(
      mockAdminUser._id,
      query,
      false,
      true
    );
  });

  it('SC-PERF-002: getReviewerHeatMap returns diurnal reviewer activity heatmap', async () => {
    const query = { month: '2026-05' };
    const res = await controller.getHeatMapresults(mockAdminUser as any, query as any);
    expect(res?.total).toBe(1);
    expect(mockPerformanceService.getHeatMapresults).toHaveBeenCalledWith(
      query,
      false,
      true
    );
  });
});
