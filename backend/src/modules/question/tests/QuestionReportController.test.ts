import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QuestionReportController } from '../controllers/QuestionReportController.js';
import { AuditAction, AuditCategory, OutComeStatus } from '#root/modules/auditTrails/interfaces/IAuditTrails.js';

describe('QuestionReportController - Excel Export & TAT SLA Reports Suite', () => {
  let controller: QuestionReportController;
  let mockQuestionService: any;
  let mockAuditTrailsService: any;

  const mockAdminUser = {
    _id: '664f00000000000000000050',
    role: 'admin',
    email: 'admin@ajrasakha.org',
    firstName: 'System',
    lastName: 'Admin',
    isTrainingUser: false,
  };

  const mockExcelBuffer = Buffer.from('mock excel spreadsheet binary data');

  beforeEach(() => {
    vi.clearAllMocks();

    mockQuestionService = {
      generateQuestionReport: vi.fn().mockResolvedValue(mockExcelBuffer),
      streamTatReport: vi.fn().mockResolvedValue(true),
      downloadOverallReport: vi.fn().mockResolvedValue(mockExcelBuffer),
      downloadFilteredReport: vi.fn().mockResolvedValue(mockExcelBuffer),
      generateDuplicateQuestionReport: vi.fn().mockResolvedValue(mockExcelBuffer),
    };

    mockAuditTrailsService = {
      createAuditTrail: vi.fn().mockResolvedValue({ _id: 'audit_rep_01' }),
    };

    controller = new QuestionReportController(
      mockQuestionService,
      mockAuditTrailsService
    );
  });

  // =========================================================================
  // 1. EXCEL REPORT DOWNLOAD ENDPOINTS
  // =========================================================================
  describe('Excel Export Endpoints', () => {
    it('SC-REP-001: downloadQuestionReport streams question database Excel buffer', async () => {
      const query = { consecutiveApprovals: '3' };
      const res = {
        setHeader: vi.fn(),
        status: vi.fn().mockReturnThis(),
        json: vi.fn(),
      } as any;

      const buffer = await controller.downloadQuestionReport(query as any, mockAdminUser as any, res);
      expect(buffer).toEqual(mockExcelBuffer);
      expect(mockQuestionService.generateQuestionReport).toHaveBeenCalledWith(
        3,
        undefined,
        undefined,
        false,
        true
      );
      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalledWith(
        expect.objectContaining({
          category: AuditCategory.DOWNLOAD_REPORTS,
          action: AuditAction.DOWNLOAD,
          outcome: expect.objectContaining({ status: OutComeStatus.SUCCESS }),
        })
      );
    });

    it('SC-REP-002: downloadTatReport exports SLA turnaround time metrics', async () => {
      const query = { startDate: '2026-01-01', endDate: '2026-01-31' };
      const res = { setHeader: vi.fn(), status: vi.fn().mockReturnThis() } as any;

      await controller.downloadTatReport(query as any, mockAdminUser as any, res);
      expect(res.setHeader).toHaveBeenCalledWith(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      expect(mockQuestionService.streamTatReport).toHaveBeenCalled();
      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalledWith(
        expect.objectContaining({
          category: AuditCategory.DOWNLOAD_REPORTS,
          action: AuditAction.DOWNLOAD,
        })
      );
    });

    it('SC-REP-003: downloadDuplicateReport exports duplicate cluster analysis', async () => {
      const query = { startDate: '2026-01-01', endDate: '2026-01-31' };
      const res = { setHeader: vi.fn(), status: vi.fn().mockReturnThis() } as any;

      const buffer = await controller.downloadDuplicateReport(query as any, mockAdminUser as any, res);
      expect(buffer).toEqual(mockExcelBuffer);
      expect(mockQuestionService.generateDuplicateQuestionReport).toHaveBeenCalled();
    });

    it('EC-REP-001 [EDGE CASE]: downloadTatReport logs FAILED audit trail on export failure', async () => {
      mockQuestionService.streamTatReport.mockRejectedValueOnce(new Error('Out of memory generating 50k rows'));
      const query = { startDate: '2026-01-01', endDate: '2026-01-31' };
      const res = { setHeader: vi.fn(), status: vi.fn().mockReturnThis() } as any;

      await expect(controller.downloadTatReport(query as any, mockAdminUser as any, res)).rejects.toThrow(
        'Out of memory generating 50k rows'
      );
      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalledWith(
        expect.objectContaining({
          outcome: expect.objectContaining({
            status: OutComeStatus.FAILED,
            errorMessage: 'Out of memory generating 50k rows',
          }),
        })
      );
    });
  });
});
