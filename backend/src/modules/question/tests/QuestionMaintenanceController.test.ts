import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QuestionMaintenanceController } from '../controllers/QuestionMaintenanceController.js';

describe('QuestionMaintenanceController - Background Jobs & Data Migrations Suite', () => {
  let controller: QuestionMaintenanceController;
  let mockQuestionService: any;
  let mockCheckOverlapsService: any;

  beforeEach(() => {
    vi.clearAllMocks();

    mockQuestionService = {
      getClosedAnswerMismatch: vi.fn().mockResolvedValue({
        window: { start: new Date(), end: new Date() },
        totalClosed: 10,
        matched: 10,
        mismatched: 0,
        items: [],
      }),
      setNormalizedDomains: vi.fn().mockResolvedValue({
        total: 50,
        matched: 42,
        modified: 42,
        notMatched: 8,
        invalid: 0,
      }),
      backfillClosedModeratorIds: vi.fn().mockResolvedValue({
        matched: 12,
        updated: 12,
        skippedNoFinalAnswer: 0,
        skippedNoApprover: 0,
      }),
      backgroundProcessAction: vi.fn().mockResolvedValue({ started: true, jobId: 'job_maint_01' }),
    };

    mockCheckOverlapsService = {
      checkOverlaps: vi.fn().mockResolvedValue({
        success: true,
        timestamp: '2026-01-01',
        results: [],
        summary: {
          totalCollections: 3,
          cleanCollections: 3,
          collectionsWithOverlaps: 0,
        },
      }),
      runMigration: vi.fn().mockResolvedValue({ success: true, processed: 100 }),
      migrateFirebaseUsers: vi.fn().mockResolvedValue({
        success: true,
        timestamp: '2026-01-01',
        logs: [],
        summary: {
          total: 50,
          created: 50,
          existing: 0,
          failed: 0,
          skipped: 0,
        },
      }),
    };

    controller = new QuestionMaintenanceController(
      mockQuestionService,
      mockCheckOverlapsService
    );
  });

  // =========================================================================
  // 1. DATA RECONCILIATION & MISMATCH DETECTION
  // =========================================================================
  describe('Data Integrity Auditing', () => {
    it('SC-MAINT-001: getClosedAnswerMismatch verifies zero orphaned closed questions', async () => {
      const res = await controller.getClosedAnswerMismatch();
      expect(res.success).toBe(true);
      expect(res.data.mismatched).toBe(0);
      expect(mockQuestionService.getClosedAnswerMismatch).toHaveBeenCalledTimes(1);
    });

    it('SC-MAINT-002: setNormalizedDomains triggers taxonomy backfill', async () => {
      const res = await controller.setNormalizedDomains([]);
      expect(res.success).toBe(true);
      expect(res.data.modified).toBe(42);
      expect(mockQuestionService.setNormalizedDomains).toHaveBeenCalledTimes(1);
    });

    it('SC-MAINT-003: backfillClosedModeratorIds heals missing moderator IDs', async () => {
      const res = await controller.backfillClosedModeratorIds({});
      expect(res.success).toBe(true);
      expect(res.data.updated).toBe(12);
      expect(mockQuestionService.backfillClosedModeratorIds).toHaveBeenCalledTimes(1);
    });
  });

  // =========================================================================
  // 2. OVERLAP ANALYSIS & USER MIGRATION
  // =========================================================================
  describe('Overlap Analysis & Firebase Migration', () => {
    it('SC-MAINT-004: checkOverlaps audits queue overlap between reviewers', async () => {
      const res = await controller.checkOverlaps();
      expect(res.summary.collectionsWithOverlaps).toBe(0);
      expect(mockCheckOverlapsService.checkOverlaps).toHaveBeenCalledTimes(1);
    });

    it('SC-MAINT-005: migrateFirebaseUsers migrates auth accounts cleanly', async () => {
      const res = await controller.migrateFirebaseUsers();
      expect(res.summary.created).toBe(50);
      expect(res.summary.failed).toBe(0);
      expect(mockCheckOverlapsService.migrateFirebaseUsers).toHaveBeenCalledTimes(1);
    });
  });
});
