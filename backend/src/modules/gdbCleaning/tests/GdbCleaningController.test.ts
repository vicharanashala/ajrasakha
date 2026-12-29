import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { validate } from 'class-validator';
import { GdbCleaningController } from '../controllers/GdbCleaningController.js';
import {
  SaveGdbCorrectionDto,
  GdbDecisionDto,
} from '../classes/validators/GdbCleaningValidators.js';
import { ObjectId } from 'mongodb';

describe('GdbCleaningController', () => {
  let controller: GdbCleaningController;
  let mockService: any;
  const mockUser: any = {
    _id: new ObjectId('64b1f28b7e21c82f2c123456'),
    email: 'admin@example.com',
    role: 'admin',
  };

  beforeEach(() => {
    mockService = {
      list: vi.fn(),
      summary: vi.fn(),
      history: vi.fn(),
      filterOptions: vi.fn(),
      get: vi.fn(),
      saveCorrection: vi.fn(),
      editQuestion: vi.fn(),
      draft: vi.fn(),
      libraryPdf: vi.fn(),
      editFlag: vi.fn(),
      editSources: vi.fn(),
      pushToGdb: vi.fn(),
      decide: vi.fn(),
    };

    controller = new GdbCleaningController(mockService);
  });

  describe('list', () => {
    it('should return list of answers based on query', async () => {
      const query = { page: 1, limit: 10 } as any;
      const expected = { rows: [], total: 0 };
      mockService.list.mockResolvedValue(expected);

      const res = await controller.list(query);
      expect(mockService.list).toHaveBeenCalledWith(query);
      expect(res).toEqual(expected);
    });
  });

  describe('summary', () => {
    it('should return summary counts', async () => {
      const query = {} as any;
      const expected = { todo: 5, fixed: 2, dismissed: 1, pushed: 0 };
      mockService.summary.mockResolvedValue(expected);

      const res = await controller.summary(query);
      expect(mockService.summary).toHaveBeenCalledWith(query);
      expect(res).toEqual(expected);
    });
  });

  describe('history', () => {
    it('should return audit history for current user', async () => {
      const query = { scope: 'me' } as any;
      const expected = [{ action: 'fix', timestamp: '2025-01-01' }];
      mockService.history.mockResolvedValue(expected);

      const res = await controller.history(query, mockUser);
      expect(mockService.history).toHaveBeenCalledWith(query, mockUser._id.toString());
      expect(res).toEqual(expected);
    });
  });

  describe('filters', () => {
    it('should return available filter options', async () => {
      const expected = { states: ['Punjab'], crops: ['Wheat'], flags: ['toxicity'] };
      mockService.filterOptions.mockResolvedValue(expected);

      const res = await controller.filters();
      expect(mockService.filterOptions).toHaveBeenCalled();
      expect(res).toEqual(expected);
    });
  });

  describe('get', () => {
    it('should return single answer details by answerId', async () => {
      const params = { answerId: 'ans-123' } as any;
      const expected = { _id: 'ans-123', checks: [] };
      mockService.get.mockResolvedValue(expected);

      const res = await controller.get(params);
      expect(mockService.get).toHaveBeenCalledWith('ans-123');
      expect(res).toEqual(expected);
    });
  });

  describe('saveCorrection', () => {
    it('should save corrected answer', async () => {
      const params = { answerId: 'ans-123' } as any;
      const body = { questionId: 'q-123', correctedAnswer: 'Corrected text' } as any;
      mockService.saveCorrection.mockResolvedValue({ success: true });

      const res = await controller.saveCorrection(params, body, mockUser);
      expect(mockService.saveCorrection).toHaveBeenCalledWith(
        'ans-123',
        'q-123',
        'Corrected text',
        mockUser._id.toString(),
      );
      expect(res).toEqual({ success: true });
    });
  });

  describe('editQuestion', () => {
    it('should edit question text and domain', async () => {
      const params = { answerId: 'ans-123' } as any;
      const body = { question: 'New question?' } as any;
      mockService.editQuestion.mockResolvedValue({ success: true });

      const res = await controller.editQuestion(params, body, mockUser);
      expect(mockService.editQuestion).toHaveBeenCalledWith('ans-123', body, mockUser);
      expect(res).toEqual({ success: true });
    });
  });

  describe('draft', () => {
    it('should draft suggested answer from library', async () => {
      const params = { answerId: 'ans-123' } as any;
      const expected = { draftAnswer: 'Suggested answer', citations: [] };
      mockService.draft.mockResolvedValue(expected);

      const res = await controller.draft(params);
      expect(mockService.draft).toHaveBeenCalledWith('ans-123');
      expect(res).toEqual(expected);
    });
  });

  describe('libraryPdf', () => {
    it('should set headers and stream library pdf', async () => {
      const params = { documentId: 'doc-123' } as any;
      const pdfBuffer = Buffer.from('PDF_CONTENT');
      mockService.libraryPdf.mockResolvedValue(pdfBuffer);

      const mockRes: any = {
        setHeader: vi.fn(),
        send: vi.fn((val) => val),
      };

      const res = await controller.libraryPdf(params, mockRes);
      expect(mockService.libraryPdf).toHaveBeenCalledWith('doc-123');
      expect(mockRes.setHeader).toHaveBeenCalledWith('Content-Type', 'application/pdf');
      expect(mockRes.setHeader).toHaveBeenCalledWith('Content-Disposition', 'inline');
      expect(mockRes.send).toHaveBeenCalledWith(pdfBuffer);
      expect(res).toEqual(pdfBuffer);
    });
  });

  describe('editFlag', () => {
    it('should update flag status', async () => {
      const params = { answerId: 'ans-123' } as any;
      const body = { flag: 'toxicity', status: 'PASS', comment: 'False positive' } as any;
      mockService.editFlag.mockResolvedValue({ success: true });

      const res = await controller.editFlag(params, body, mockUser);
      expect(mockService.editFlag).toHaveBeenCalledWith('ans-123', body, mockUser._id.toString());
      expect(res).toEqual({ success: true });
    });
  });

  describe('editSources', () => {
    it('should update answer sources', async () => {
      const params = { answerId: 'ans-123' } as any;
      const body = { questionId: 'q-123', sources: ['source-1'] } as any;
      mockService.editSources.mockResolvedValue({ success: true });

      const res = await controller.editSources(params, body, mockUser);
      expect(mockService.editSources).toHaveBeenCalledWith(
        'ans-123',
        'q-123',
        ['source-1'],
        mockUser._id.toString(),
      );
      expect(res).toEqual({ success: true });
    });
  });

  describe('push', () => {
    it('should push accepted correction to GDB', async () => {
      const params = { answerId: 'ans-123' } as any;
      mockService.pushToGdb.mockResolvedValue({ pushed: true });

      const res = await controller.push(params, mockUser);
      expect(mockService.pushToGdb).toHaveBeenCalledWith('ans-123', mockUser._id.toString());
      expect(res).toEqual({ pushed: true });
    });
  });

  describe('decide', () => {
    it('should accept or dismiss correction', async () => {
      const params = { answerId: 'ans-123' } as any;
      const body = { decision: 'FIXED' } as any;
      mockService.decide.mockResolvedValue({ status: 'FIXED' });

      const res = await controller.decide(params, body, mockUser);
      expect(mockService.decide).toHaveBeenCalledWith('ans-123', body, mockUser._id.toString());
      expect(res).toEqual({ status: 'FIXED' });
    });
  });

  describe('validators - 100000 character answer limit', () => {
    it('SaveGdbCorrectionDto accepts up to 100000 chars and rejects 100001 chars', async () => {
      const validDto = new SaveGdbCorrectionDto();
      validDto.questionId = 'q-1';
      validDto.correctedAnswer = 'a'.repeat(100000);
      expect(await validate(validDto)).toHaveLength(0);

      const oversizeDto = new SaveGdbCorrectionDto();
      oversizeDto.questionId = 'q-1';
      oversizeDto.correctedAnswer = 'a'.repeat(100001);
      const errors = await validate(oversizeDto);
      expect(errors.length).toBeGreaterThan(0);
    });

    it('GdbDecisionDto accepts up to 100000 chars for optional correctedAnswer and rejects > 100000', async () => {
      const validDto = new GdbDecisionDto();
      validDto.action = 'accept';
      validDto.correctedAnswer = 'b'.repeat(100000);
      expect(await validate(validDto)).toHaveLength(0);

      const oversizeDto = new GdbDecisionDto();
      oversizeDto.action = 'accept';
      oversizeDto.correctedAnswer = 'b'.repeat(100001);
      const errors = await validate(oversizeDto);
      expect(errors.length).toBeGreaterThan(0);
    });
  });
});
