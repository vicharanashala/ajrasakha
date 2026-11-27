import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ForbiddenError, BadRequestError } from 'routing-controllers';
import { LocationController } from '../controllers/locationController.js';

describe('LocationController - LGD Geospatial Taxonomy & KVK Directory Suite', () => {
  let controller: LocationController;
  let mockLocationService: any;

  const mockAdminUser = {
    _id: '664f00000000000000000120',
    role: 'admin',
    email: 'admin@lgd.gov.in',
    firstName: 'Admin',
    lastName: 'LGD',
  };

  const mockReviewerUser = {
    _id: '664f00000000000000000121',
    role: 'reviewer',
    email: 'reviewer@ajrasakha.org',
  };

  beforeEach(() => {
    vi.clearAllMocks();

    mockLocationService = {
      getStates: vi.fn().mockResolvedValue([
        { stateCode: 29, stateNameEnglish: 'Karnataka', aliases: ['KA', 'Kar'] },
      ]),
      updateStateAliases: vi.fn().mockResolvedValue({
        stateCode: 29,
        stateNameEnglish: 'Karnataka',
        aliases: ['KA', 'Kar', 'Karnataka State'],
      }),
    };

    controller = new LocationController(mockLocationService);
  });

  it('SC-LGD-001: getStates returns official LGD state master list', async () => {
    const res = await controller.getStates();
    expect(res).toHaveLength(1);
    expect(res[0].stateNameEnglish).toBe('Karnataka');
    expect(mockLocationService.getStates).toHaveBeenCalledTimes(1);
  });

  it('SC-LGD-002: Admin updates state aliases successfully', async () => {
    const body = { aliases: ['KA', 'Kar', 'Karnataka State'] };
    const res = await controller.updateStateAliases(mockAdminUser as any, 29, body);
    expect(res.aliases).toContain('Karnataka State');
    expect(mockLocationService.updateStateAliases).toHaveBeenCalledWith(29, body.aliases, undefined);
  });

  it('EC-LGD-001 [EDGE CASE]: Non-privileged user blocked from updating state aliases with ForbiddenError', async () => {
    const body = { aliases: ['KA'] };
    await expect(controller.updateStateAliases(mockReviewerUser as any, 29, body)).rejects.toThrow(
      ForbiddenError
    );
    expect(mockLocationService.updateStateAliases).not.toHaveBeenCalled();
  });

  it('EC-LGD-002 [EDGE CASE]: updateStateAliases rejects non-array aliases with BadRequestError', async () => {
    const body = { aliases: 'not-an-array' as any };
    await expect(controller.updateStateAliases(mockAdminUser as any, 29, body)).rejects.toThrow(
      BadRequestError
    );
  });
});
