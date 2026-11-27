import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ContextController } from '../controllers/ContextController.js';

describe('ContextController - Audio Transcript & Raw Context Ingestion Suite', () => {
  let controller: ContextController;
  let mockContextService: any;

  const mockUser = {
    _id: '664f00000000000000000080',
    role: 'author',
    email: 'author@ajrasakha.org',
    isTester: false,
  };

  const mockTester = {
    _id: '664f00000000000000000081',
    role: 'tester',
    isTester: true,
  };

  beforeEach(() => {
    vi.clearAllMocks();

    mockContextService = {
      addContext: vi.fn().mockResolvedValue({ insertedId: 'ctx_new_100' }),
    };

    controller = new ContextController(mockContextService);
  });

  it('SC-CTX-001: addContext creates context document from audio transcript', async () => {
    const body = { transcript: 'Field survey reports stem borer attack in kharif paddy.' };
    const res = await controller.addContext(body, mockUser as any);
    expect(res).toEqual({ insertedId: 'ctx_new_100' });
    expect(mockContextService.addContext).toHaveBeenCalledWith(
      mockUser._id,
      body.transcript
    );
  });

  it('EC-CTX-001 [EDGE CASE]: addContext blocks tester users via verifyNotTester', async () => {
    const body = { transcript: 'Tester transcript' };
    await expect(controller.addContext(body, mockTester as any)).rejects.toThrow();
    expect(mockContextService.addContext).not.toHaveBeenCalled();
  });
});
