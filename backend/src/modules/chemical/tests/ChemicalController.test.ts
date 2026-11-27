import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ForbiddenError, NotFoundError } from 'routing-controllers';
import { ChemicalController } from '../controllers/ChemicalController.js';

describe('ChemicalController - CIBRC Banned Chemicals Registry & RBAC Gate', () => {
  let controller: ChemicalController;
  let mockChemicalService: any;

  const mockAdminUser = {
    _id: '664f00000000000000000020',
    role: 'admin',
    email: 'admin@cibrc.gov.in',
    firstName: 'Director',
    lastName: 'CIBRC',
  };

  const mockModeratorUser = {
    _id: '664f00000000000000000021',
    role: 'moderator',
    email: 'mod@ajrasakha.org',
    firstName: 'Safety',
    lastName: 'Moderator',
  };

  const mockReviewerUser = {
    _id: '664f00000000000000000022',
    role: 'reviewer',
    email: 'reviewer@ajrasakha.org',
    firstName: 'Field',
    lastName: 'Expert',
  };

  const mockChemicalMonocrotophos = {
    _id: 'chem_001',
    name: 'Monocrotophos',
    status: 'banned',
    bannedNotificationNo: 'S.O. 1234(E)',
    alternativeDirectives: 'Use Neem oil (Azadirachtin) or Imidacloprid within prescribed safety intervals.',
  };

  beforeEach(() => {
    vi.clearAllMocks();

    mockChemicalService = {
      getAllChemicals: vi.fn().mockResolvedValue({
        chemicals: [mockChemicalMonocrotophos],
        totalCount: 1,
        totalPages: 1,
      }),
      getChemicalById: vi.fn().mockResolvedValue(mockChemicalMonocrotophos),
      createChemical: vi.fn().mockResolvedValue(mockChemicalMonocrotophos),
      updateChemical: vi.fn().mockResolvedValue(mockChemicalMonocrotophos),
      deleteChemical: vi.fn().mockResolvedValue(true),
    };

    controller = new ChemicalController(mockChemicalService);
  });

  // =========================================================================
  // 1. QUERY & SEARCH WORKFLOWS
  // =========================================================================
  describe('Query & Search CIBRC Registry', () => {
    it('SC-CHEM-001: getAllChemicals returns paginated list with filter criteria', async () => {
      const query = { page: 1, limit: 10, search: 'Monocrotophos', status: 'banned' };
      const res = await controller.getAllChemicals(query as any);
      expect(res.chemicals).toHaveLength(1);
      expect(res.chemicals[0].name).toBe('Monocrotophos');
      expect(res.totalCount).toBe(1);
      expect(mockChemicalService.getAllChemicals).toHaveBeenCalledWith(query);
    });

    it('SC-CHEM-002: getChemicalById returns chemical when ID exists', async () => {
      const res = await controller.getChemicalById({ chemicalId: 'chem_001' } as any);
      expect(res.success).toBe(true);
      expect(res.data.name).toBe('Monocrotophos');
      expect(mockChemicalService.getChemicalById).toHaveBeenCalledWith('chem_001');
    });

    it('EC-CHEM-001 [EDGE CASE]: getChemicalById throws NotFoundError (404) for unknown ID', async () => {
      mockChemicalService.getChemicalById.mockResolvedValueOnce(null);
      await expect(controller.getChemicalById({ chemicalId: 'chem_999' } as any)).rejects.toThrow(
        NotFoundError
      );
    });
  });

  // =========================================================================
  // 2. RBAC & PERMISSION GUARD (Admin & Moderator Write Only)
  // =========================================================================
  describe('RBAC Write Gate (createChemical, updateChemical, deleteChemical)', () => {
    it('SC-CHEM-003: Admin successfully creates banned chemical record', async () => {
      const body = { name: 'Monocrotophos', status: 'banned' };
      const res = await controller.createChemical(body as any, mockAdminUser as any);
      expect(res.success).toBe(true);
      expect(res.message).toContain('Monocrotophos');
      expect(mockChemicalService.createChemical).toHaveBeenCalledWith(body, mockAdminUser._id);
    });

    it('SC-CHEM-004: Moderator successfully creates chemical entry', async () => {
      const body = { name: 'Endosulfan', status: 'banned' };
      mockChemicalService.createChemical.mockResolvedValueOnce({ ...mockChemicalMonocrotophos, name: 'Endosulfan' });
      const res = await controller.createChemical(body as any, mockModeratorUser as any);
      expect(res.success).toBe(true);
      expect(res.message).toContain('Endosulfan');
    });

    it('EC-CHEM-002 [EDGE CASE]: Non-privileged user (reviewer) blocked with ForbiddenError (403)', async () => {
      const body = { name: 'Phorate', status: 'banned' };
      await expect(controller.createChemical(body as any, mockReviewerUser as any)).rejects.toThrow(
        ForbiddenError
      );
      expect(mockChemicalService.createChemical).not.toHaveBeenCalled();
    });

    it('EC-CHEM-003 [EDGE CASE]: Non-privileged user cannot update chemicals', async () => {
      const body = { name: 'Chlorpyrifos', status: 'restricted' };
      await expect(
        controller.updateChemical({ chemicalId: 'chem_001' } as any, body as any, mockReviewerUser as any)
      ).rejects.toThrow(ForbiddenError);
      expect(mockChemicalService.updateChemical).not.toHaveBeenCalled();
    });

    it('EC-CHEM-004 [EDGE CASE]: updateChemical throws NotFoundError if target chemical does not exist', async () => {
      mockChemicalService.updateChemical.mockResolvedValueOnce(null);
      const body = { name: 'Unknown', status: 'active' };
      await expect(
        controller.updateChemical({ chemicalId: 'chem_missing' } as any, body as any, mockAdminUser as any)
      ).rejects.toThrow(NotFoundError);
    });

    it('EC-CHEM-005 [EDGE CASE]: Non-privileged user cannot delete chemicals', async () => {
      await expect(
        controller.deleteChemical({ chemicalId: 'chem_001' } as any, mockReviewerUser as any)
      ).rejects.toThrow(ForbiddenError);
      expect(mockChemicalService.deleteChemical).not.toHaveBeenCalled();
    });

    it('SC-CHEM-005: Admin successfully deletes chemical entry', async () => {
      const res = await controller.deleteChemical({ chemicalId: 'chem_001' } as any, mockAdminUser as any);
      expect(res.success).toBe(true);
      expect(mockChemicalService.deleteChemical).toHaveBeenCalledWith('chem_001');
    });
  });
});
