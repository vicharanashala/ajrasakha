import 'reflect-metadata';
import { Readable } from 'stream';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PopUploadsController } from '../controllers/PopUploadsController.js';
import { PopUploadsService } from '../services/PopUploadsService.js';
import { faqPopConfig } from '#root/config/faqPop.js';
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

  describe('PopUploadsService - X-Service-Key forwarding (#1561)', () => {
    it('forwards X-Service-Key header to POP when popServiceKey is configured and omits when empty', async () => {
      const mockPendingRepo: any = {
        resetStuckProcessing: vi.fn().mockResolvedValue(undefined),
        claimNext: vi.fn().mockResolvedValue(null),
        readFile: vi.fn().mockImplementation(async () => Readable.from([Buffer.from('%PDF-1.4')])),
      };
      const mockPopRepo: any = {};
      const mockNotificationService: any = { notifyPopUploadQueued: vi.fn().mockResolvedValue(undefined) };

      const service = new PopUploadsService(mockPendingRepo, mockPopRepo, mockNotificationService);
      const doc: any = {
        _id: new ObjectId(),
        gridfsFileId: 'gf-1',
        mimetype: 'application/pdf',
        filename: 'doc.pdf',
        placements: [{ state: 'Punjab', crop: 'Wheat' }],
        language: 'en',
        fields: { domain: ['Crop Advisory'] },
        popUserId: 'pop-u1',
        popUserRole: 'admin',
      };

      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        status: 201,
      } as any);

      const prevUrl = faqPopConfig.popApiUrl;
      const prevKey = faqPopConfig.popServiceKey;
      try {
        faqPopConfig.popApiUrl = 'https://pop.example.org';
        faqPopConfig.popServiceKey = 'secret-pop-key';
        await (service as any).forwardToPop(doc);
        expect(fetchSpy).toHaveBeenLastCalledWith(
          'https://pop.example.org/dashboard/uploads',
          expect.objectContaining({
            method: 'POST',
            headers: expect.objectContaining({
              'X-User-Id': 'pop-u1',
              'X-User-Role': 'admin',
              'X-Service-Key': 'secret-pop-key',
            }),
          }),
        );

        faqPopConfig.popServiceKey = '';
        await (service as any).forwardToPop(doc);
        const lastHeaders = (fetchSpy.mock.calls.at(-1)?.[1] as any)?.headers || {};
        expect(lastHeaders['X-Service-Key']).toBeUndefined();
      } finally {
        faqPopConfig.popApiUrl = prevUrl;
        faqPopConfig.popServiceKey = prevKey;
        fetchSpy.mockRestore();
      }
    });
  });
});
