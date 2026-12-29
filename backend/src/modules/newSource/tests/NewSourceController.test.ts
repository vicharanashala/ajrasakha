import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NewSourceController } from '../controllers/NewSourceController.js';
import { ObjectId } from 'mongodb';

describe('NewSourceController', () => {
  let controller: NewSourceController;
  let mockNewSourceService: any;
  let mockAuditTrailsService: any;

  const mockUser: any = {
    _id: new ObjectId('64b1f28b7e21c82f2c123456'),
    firstName: 'John',
    lastName: 'Doe',
    email: 'john@example.com',
    role: 'expert',
  };

  beforeEach(() => {
    mockNewSourceService = {
      startNewSource: vi.fn(),
      completeNewSource: vi.fn(),
      closeNewSource: vi.fn(),
      recordMissingPopDocument: vi.fn(),
    };

    mockAuditTrailsService = {
      createAuditTrail: vi.fn(),
    };

    controller = new NewSourceController(
      mockNewSourceService,
      mockAuditTrailsService,
    );
  });

  describe('start', () => {
    it('should start a new source edit session', async () => {
      const mockResult = { _id: 'ns-1', status: 'in-progress' };
      mockNewSourceService.startNewSource.mockResolvedValue(mockResult);

      const body = { answerId: 'ans-1', questionId: 'q-1' };
      const res = await controller.start(body, mockUser);

      expect(mockNewSourceService.startNewSource).toHaveBeenCalledWith({
        answerId: 'ans-1',
        questionId: 'q-1',
        userId: mockUser._id.toString(),
        userName: 'John Doe',
        role: 'expert',
      });
      expect(res).toEqual(mockResult);
    });
  });

  describe('complete', () => {
    it('should complete source update and record audit trail on success', async () => {
      const mockResult = { _id: 'ns-1', status: 'completed' };
      mockNewSourceService.completeNewSource.mockResolvedValue(mockResult);

      const body = {
        sources: [
          {
            source: 'PAU Package of Practices',
            url: 'https://pau.edu',
            type: 'POP',
          } as any,
        ],
      };

      const res = await controller.complete('ns-1', body, mockUser);
      expect(mockNewSourceService.completeNewSource).toHaveBeenCalledWith({
        id: 'ns-1',
        sources: body.sources,
        userId: mockUser._id.toString(),
        role: 'expert',
      });
      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalled();
      expect(res).toEqual(mockResult);
    });

    it('should record failed audit trail when completion throws', async () => {
      mockNewSourceService.completeNewSource.mockRejectedValue(new Error('Save error'));

      await expect(
        controller.complete('ns-1', { sources: [] }, mockUser),
      ).rejects.toThrow('Save error');

      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalled();
    });
  });

  describe('close', () => {
    it('should close edit source session', async () => {
      const mockResult = { _id: 'ns-1', status: 'closed' };
      mockNewSourceService.closeNewSource.mockResolvedValue(mockResult);

      const res = await controller.close('ns-1', mockUser);
      expect(mockNewSourceService.closeNewSource).toHaveBeenCalledWith('ns-1', mockUser._id.toString());
      expect(res).toEqual(mockResult);
    });
  });

  describe('recordMissingPopDocument', () => {
    it('should record missing PoP document fields and log audit trail', async () => {
      const mockResult = { _id: 'ns-1' };
      mockNewSourceService.recordMissingPopDocument.mockResolvedValue(mockResult);

      const body = {
        popId: 'pop-123',
        missingFields: ['crop'] as any,
        updatedFields: { crop: 'Wheat' } as any,
      };

      const res = await controller.recordMissingPopDocument('ans-1', body, mockUser);
      expect(mockNewSourceService.recordMissingPopDocument).toHaveBeenCalledWith({
        answerId: 'ans-1',
        popId: 'pop-123',
        missingFields: ['crop'],
        updatedFields: { crop: 'Wheat' },
        userId: mockUser._id.toString(),
      });
      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalled();
      expect(res).toEqual(mockResult);
    });

    it('should record failed audit trail on error', async () => {
      mockNewSourceService.recordMissingPopDocument.mockRejectedValue(new Error('Record failed'));

      await expect(
        controller.recordMissingPopDocument(
          'ans-1',
          { popId: 'pop-123', missingFields: [] },
          mockUser,
        ),
      ).rejects.toThrow('Record failed');

      expect(mockAuditTrailsService.createAuditTrail).toHaveBeenCalled();
    });
  });
});
