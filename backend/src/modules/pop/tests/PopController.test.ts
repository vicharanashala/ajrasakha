import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PopController } from '../controllers/PopController.js';

describe('PopController - Package of Practices Source Reference Suite', () => {
  let controller: PopController;
  let mockPopService: any;

  beforeEach(() => {
    vi.clearAllMocks();

    mockPopService = {
      lookupBySource: vi.fn().mockResolvedValue({
        found: true,
        document: {
          shareable_link: 'https://icar.gov.in/pop/paddy-2025.pdf',
          shareable_name: 'UAS Package of Practices 2025',
          year_of_release: 2025,
        },
      }),
      updateMissingFields: vi.fn().mockResolvedValue({
        found: true,
        updated: true,
      }),
    };

    controller = new PopController(mockPopService);
  });

  it('SC-POP-001: lookup returns PoP document reference matching shareable link', async () => {
    const query = { source: 'https://icar.gov.in/pop/paddy-2025.pdf' };
    const res = await controller.lookup(query);
    expect(res.found).toBe(true);
    expect(mockPopService.lookupBySource).toHaveBeenCalledWith(query.source);
  });

  it('EC-POP-001 [EDGE CASE]: lookup returns found:false when source query is empty', async () => {
    const res = await controller.lookup({});
    expect(res).toEqual({ found: false });
    expect(mockPopService.lookupBySource).not.toHaveBeenCalled();
  });

  it('SC-POP-002: updateMissingFields updates year of release on reference document', async () => {
    const body = { year_of_release: 2026 };
    const res = await controller.updateMissingFields('doc_101', body as any);
    expect(res.found).toBe(true);
    expect(mockPopService.updateMissingFields).toHaveBeenCalledWith('doc_101', body);
  });
});
