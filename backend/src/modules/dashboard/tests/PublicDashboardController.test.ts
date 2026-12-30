import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ForbiddenError, BadRequestError } from 'routing-controllers';
import { PublicDashboardController } from '../controllers/PublicDashboardController.js';

describe('PublicDashboardController - Public Analytics & Admin Gated Settings Suite', () => {
  let controller: PublicDashboardController;
  let mockPublicDashboardService: any;

  const mockAdminUser = {
    _id: '664f00000000000000000050',
    role: 'admin',
    email: 'admin@ajrasakha.org',
  };

  const mockAuditorUser = {
    _id: '664f00000000000000000051',
    role: 'auditor',
    email: 'auditor@ajrasakha.org',
  };

  beforeEach(() => {
    vi.clearAllMocks();

    mockPublicDashboardService = {
      getSaturatedCrops: vi.fn().mockResolvedValue([
        { state: 'Karnataka', crops: ['Paddy', 'Cotton'], count: 1540 },
      ]),
      getActiveUsers: vi.fn().mockResolvedValue([
        {
          firstName: 'Ramesh',
          lastName: 'Patil',
          role: 'expert',
          university: 'UAS Raichur',
          createdAt: new Date('2025-01-01'),
        },
      ]),
      getItems: vi.fn().mockResolvedValue([
        { name: 'saturation_limit', value: 1000 },
        { name: 'outreach_video_banner', value: 'https://storage.googleapis.com/annam/banner.mp4' },
      ]),
      addItem: vi.fn().mockResolvedValue({ name: 'saturation_limit', value: 1200 }),
    };

    controller = new PublicDashboardController(mockPublicDashboardService);
  });

  // =========================================================================
  // 1. PUBLIC (NO AUTH) ENDPOINTS
  // =========================================================================
  describe('Public Unauthenticated Analytics', () => {
    it('SC-DASH-001: getSaturatedCrops returns crop groups without auth', async () => {
      const res = await controller.getSaturatedCrops();
      expect(res).toHaveLength(1);
      expect(res[0].state).toBe('Karnataka');
      expect(res[0].crops).toContain('Paddy');
      expect(mockPublicDashboardService.getSaturatedCrops).toHaveBeenCalledTimes(1);
    });

    it('SC-DASH-002: getActiveUsers exposes only public-facing safe profile fields', async () => {
      const res = await controller.getActiveUsers();
      expect(res).toHaveLength(1);
      expect(res[0].firstName).toBe('Ramesh');
      expect(res[0]).not.toHaveProperty('password');
      expect(res[0]).not.toHaveProperty('firebaseUID');
    });

    it('SC-DASH-003: getItems lists all public dashboard configurations', async () => {
      const res = await controller.getItems();
      expect(res).toHaveLength(2);
      expect(mockPublicDashboardService.getItems).toHaveBeenCalledTimes(1);
    });
  });

  // =========================================================================
  // 2. ADMIN-GATED ITEM CONFIGURATIONS
  // =========================================================================
  describe('Admin Gated Dashboard Controls (assertAdmin)', () => {
    it('SC-DASH-004: Admin adds dashboard configuration item', async () => {
      const body = { name: 'saturation_limit', value: 1200 };
      const res = await controller.addItem(body, mockAdminUser as any);
      expect(res.name).toBe('saturation_limit');
      expect(res.value).toBe(1200);
      expect(mockPublicDashboardService.addItem).toHaveBeenCalledWith('saturation_limit', 1200);
    });

    it('EC-DASH-001 [EDGE CASE]: Non-admin role blocked from adding items with ForbiddenError', async () => {
      const body = { name: 'saturation_limit', value: 1200 };
      await expect(controller.addItem(body, mockAuditorUser as any)).rejects.toThrow(
        ForbiddenError
      );
      expect(mockPublicDashboardService.addItem).not.toHaveBeenCalled();
    });

    it('EC-DASH-002 [EDGE CASE]: uploadMedia throws BadRequestError when file is missing', async () => {
      await expect(
        controller.uploadMedia(null as any, 'image', 'banner', mockAdminUser as any)
      ).rejects.toThrow(BadRequestError);
    });

    it('EC-DASH-003 [EDGE CASE]: uploadMedia blocks non-admin users with ForbiddenError', async () => {
      const mockFile = { originalname: 'banner.png', buffer: Buffer.from('') } as any;
      await expect(
        controller.uploadMedia(mockFile, 'image', 'banner', mockAuditorUser as any)
      ).rejects.toThrow(ForbiddenError);
    });
  });
});
