import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AuditTrailsController } from '../controllers/AuditTrailsController.js';

describe('AuditTrailsController - Compliance & RBAC Audit Logging Suite', () => {
  let controller: any;
  let mockAuditTrailsService: any;

  const mockAdminUser = {
    _id: '664f00000000000000000060',
    role: 'admin',
    email: 'admin@ajrasakha.org',
  };

  const mockModeratorUser = {
    _id: '664f00000000000000000061',
    role: 'moderator',
    email: 'moderator@ajrasakha.org',
  };

  beforeEach(() => {
    vi.clearAllMocks();

    mockAuditTrailsService = {
      getAuditTrails: vi.fn().mockResolvedValue({
        data: [{ _id: 'audit_1', category: 'QUESTION', action: 'QUESTION_CREATED' }],
        totalCount: 1,
      }),
      getAuditTrailsByModeratorId: vi.fn().mockResolvedValue({
        data: [{ _id: 'audit_2', category: 'ANSWER', action: 'REVIEW_ANSWER' }],
        totalCount: 1,
      }),
      getAuditTrailById: vi.fn().mockResolvedValue({
        _id: 'audit_1',
        category: 'QUESTION',
      }),
    };

    controller = new (AuditTrailsController as any)(mockAuditTrailsService);
  });

  it('SC-AUDIT-001: Admin retrieves all system-wide audit trails', async () => {
    const res = await controller.getAllAuditTrails(
      mockAdminUser,
      1,
      10,
      '2026-01-01',
      '2026-01-31'
    );
    expect(res.data).toHaveLength(1);
    expect(mockAuditTrailsService.getAuditTrails).toHaveBeenCalledWith(
      1,
      10,
      '2026-01-01',
      '2026-01-31',
      undefined,
      undefined,
      undefined,
      undefined
    );
  });

  it('SC-AUDIT-002 [EDGE CASE]: Non-admin moderator is restricted to their own audit logs', async () => {
    const res = await controller.getAllAuditTrails(
      mockModeratorUser,
      1,
      10,
      undefined,
      undefined,
      'ANSWER'
    );
    expect(res.data).toHaveLength(1);
    expect(mockAuditTrailsService.getAuditTrailsByModeratorId).toHaveBeenCalledWith(
      mockModeratorUser._id,
      1,
      10,
      undefined,
      undefined,
      'ANSWER',
      undefined,
      undefined,
      undefined
    );
  });
});
