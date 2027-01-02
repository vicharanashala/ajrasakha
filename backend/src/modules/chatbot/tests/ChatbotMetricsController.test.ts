import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ChatbotMetricsController } from '../controllers/ChatbotMetricsController.js';

describe('ChatbotMetricsController', () => {
  let controller: ChatbotMetricsController;
  let mockChatbotService: any;
  let mockAuditTrailsService: any;

  beforeEach(() => {
    mockChatbotService = {
      getRetentionMetrics: vi.fn(),
      getUserQuestionsData: vi.fn(),
      getUserMessageMetricDetails: vi.fn(),
    };

    mockAuditTrailsService = {
      createAuditTrail: vi.fn(),
    };

    controller = new ChatbotMetricsController(
      mockChatbotService,
      mockAuditTrailsService,
    );
  });

  describe('getRetentionMetrics', () => {
    it('should parse dates and return retention metrics', async () => {
      const mockMetrics = { cohort: [] };
      mockChatbotService.getRetentionMetrics.mockResolvedValue(mockMetrics);

      const query = {
        startDate: '2025-01-01',
        endDate: '2025-01-31',
        source: 'annam',
        userType: 'farmer',
        requestType: 'weekly',
      } as any;

      const res = await controller.getRetentionMetrics(query);
      expect(mockChatbotService.getRetentionMetrics).toHaveBeenCalledWith(
        'annam',
        'farmer',
        'weekly',
        new Date('2025-01-01'),
        new Date('2025-01-31'),
      );
      expect(res).toEqual(mockMetrics);
    });

    it('should handle undefined dates', async () => {
      mockChatbotService.getRetentionMetrics.mockResolvedValue({});

      const query = {
        source: 'whatsapp',
      } as any;

      await controller.getRetentionMetrics(query);
      expect(mockChatbotService.getRetentionMetrics).toHaveBeenCalledWith(
        'whatsapp',
        undefined,
        undefined,
        undefined,
        undefined,
      );
    });
  });

  describe('getUserQuestionsData', () => {
    it('should query user questions data with defaults and custom parameters', async () => {
      const mockResult = { questions: [], total: 0 };
      mockChatbotService.getUserQuestionsData.mockResolvedValue(mockResult);

      const res = await controller.getUserQuestionsData(
        'user@example.com',
        'annam',
        'farmer',
        2,
        25,
        '2025-01-01',
        '2025-01-15',
      );

      expect(mockChatbotService.getUserQuestionsData).toHaveBeenCalledWith(
        'user@example.com',
        'annam',
        'farmer',
        2,
        25,
        '2025-01-01',
        '2025-01-15',
      );
      expect(res).toEqual(mockResult);
    });
  });

  describe('getUserMessageMetricDetails', () => {
    it('should retrieve metric details by userId and metric type', async () => {
      const mockDetails = { metrics: [] };
      mockChatbotService.getUserMessageMetricDetails.mockResolvedValue(mockDetails);

      const res = await controller.getUserMessageMetricDetails('u-123', 'active_days', 1, 10);
      expect(mockChatbotService.getUserMessageMetricDetails).toHaveBeenCalledWith(
        'u-123',
        'active_days',
        1,
        10,
      );
      expect(res).toEqual(mockDetails);
    });
  });
});
