import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PopUploadsController } from '../controllers/PopUploadsController.js';
import { ObjectId } from 'mongodb';

describe('PopUploadsController', () => {
  let controller: PopUploadsController;
  let mockPopUploadsService: any;

  const mockUser: any = {
    _id: new ObjectId('64b1f28b7e21c82f2c123456'),
    email: 'admin@example.com',
    role: 'admin',
  };

  beforeEach(() => {
    mockPopUploadsService = {
      intake: vi.fn(),
      getMine: vi.fn(),
    };

    controller = new PopUploadsController(mockPopUploadsService);
  });

  describe('create', () => {
    it('should intake uploaded pop document file', async () => {
      const mockFile: any = {
        originalname: 'pop.pdf',
        mimetype: 'application/pdf',
        size: 1024,
      };

      const mockResult = { uploadId: 'up-123', status: 'queued' };
      mockPopUploadsService.intake.mockResolvedValue(mockResult);

      const req = {
        body: {
          fields_json: '{"crop":"Wheat"}',
          placements_json: '[]',
          language: 'en',
        },
      };

      const res = await controller.create(mockFile, mockUser, req);
      expect(mockPopUploadsService.intake).toHaveBeenCalledWith(
        mockFile,
        '{"crop":"Wheat"}',
        '[]',
        'en',
        mockUser,
        mockUser._id.toString(),
        'admin',
      );
      expect(res).toEqual(mockResult);
    });

    it('should handle empty body safely', async () => {
      const mockFile: any = { originalname: 'pop.pdf' };
      mockPopUploadsService.intake.mockResolvedValue({ uploadId: 'up-1' });

      await controller.create(mockFile, mockUser, {});
      expect(mockPopUploadsService.intake).toHaveBeenCalledWith(
        mockFile,
        undefined,
        undefined,
        undefined,
        mockUser,
        mockUser._id.toString(),
        'admin',
      );
    });
  });

  describe('listMine', () => {
    it('should list pending uploads for current user', async () => {
      const mockUploads = [{ uploadId: 'up-1', status: 'processing' }];
      mockPopUploadsService.getMine.mockResolvedValue(mockUploads);

      const res = await controller.listMine(mockUser);
      expect(mockPopUploadsService.getMine).toHaveBeenCalledWith(mockUser._id.toString());
      expect(res).toEqual(mockUploads);
    });
  });
});
