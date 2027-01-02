import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BadRequestError } from 'routing-controllers';
import { OrganizationController } from '../controllers/OrganizationController.js';

describe('OrganizationController - KVK & University Directory Suite', () => {
  let controller: OrganizationController;
  let mockOrganizationService: any;
  let mockAuditTrailsService: any;

  const mockAdminUser = {
    _id: '664f00000000000000000110',
    role: 'admin',
    email: 'admin@icar.gov.in',
    firstName: 'Director',
    lastName: 'KVK',
  };

  const mockOrg = {
    _id: 'org_kvk_01',
    org_name: 'KVK Belagavi',
    type: 'district',
    state: 'Karnataka',
  };

  beforeEach(() => {
    vi.clearAllMocks();

    mockOrganizationService = {
      search: vi.fn().mockResolvedValue({
        organizations: [mockOrg],
        totalPages: 1,
      }),
      create: vi.fn().mockResolvedValue(mockOrg),
      update: vi.fn().mockResolvedValue(mockOrg),
      delete: vi.fn().mockResolvedValue(true),
    };

    mockAuditTrailsService = {
      createAuditTrail: vi.fn().mockResolvedValue({ _id: 'audit_org_01' }),
    };

    controller = new OrganizationController(
      mockOrganizationService,
      mockAuditTrailsService
    );
  });

  it('SC-ORG-001: search returns paginated organizations matching type', async () => {
    const query = { search: 'Belagavi', type: 'district' as any };
    const res = await controller.search(query);
    expect(res.organizations).toHaveLength(1);
    expect(res.organizations[0].org_name).toBe('KVK Belagavi');
  });

  it('EC-ORG-001 [EDGE CASE]: search rejects invalid organization type with BadRequestError', async () => {
    const query = { type: 'invalid_tier' as any };
    await expect(controller.search(query)).rejects.toThrow(BadRequestError);
    expect(mockOrganizationService.search).not.toHaveBeenCalled();
  });
});
