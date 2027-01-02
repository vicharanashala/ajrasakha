import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';

process.env.PLIVO_AUTH_ID = process.env.PLIVO_AUTH_ID || 'MAMAYYYYYYYYYYYYYYYY';
process.env.PLIVO_AUTH_TOKEN = process.env.PLIVO_AUTH_TOKEN || 'dummy_plivo_auth_token_for_tests';
process.env.PLIVO_ENDPOINT_USERNAME_AGENT_1 = 'agent_endpoint_user_1';

import { PlivoController } from '../controllers/PlivoController.js';

describe('PlivoController - Voice Telephony Webhooks & Inbound Stream Suite', () => {
  let controller: PlivoController;
  let mockCallDetailsRepository: any;
  let mockUserService: any;
  let mockPlivoService: any;

  beforeEach(() => {
    vi.clearAllMocks();

    mockCallDetailsRepository = {
      createCallRecord: vi.fn().mockResolvedValue({ _id: 'call_rec_01' }),
      updateCallRecord: vi.fn().mockResolvedValue({ modifiedCount: 1 }),
    };

    mockUserService = {
      findAndMarkAvailableAgent: vi.fn().mockResolvedValue({
        _id: 'agent_user_01',
        agent: 'agent_1',
      }),
      markAgentAsAvailable: vi.fn().mockResolvedValue(true),
    };

    mockPlivoService = {
      setCallAgent: vi.fn(),
      getCallAgent: vi.fn().mockReturnValue('agent_user_01'),
    };

    controller = new PlivoController(
      mockCallDetailsRepository,
      mockUserService,
      mockPlivoService
    );
  });

  // =========================================================================
  // 1. INBOUND CALL DISPATCH & AGENT ALLOCATION
  // =========================================================================
  describe('Inbound Call Handling (/plivo/answer)', () => {
    it('SC-PLIVO-001: Dispatches inbound call, allocates available agent, and sets XML response', async () => {
      const req = {
        body: {
          CallUUID: 'uuid_call_12345',
          From: '+919876543210',
        },
      } as any;

      let responseBody = '';
      const res = {
        set: vi.fn(),
        status: vi.fn().mockReturnThis(),
        send: vi.fn((content) => { responseBody = content; }),
      } as any;

      await controller.answer(req, res);

      expect(mockUserService.findAndMarkAvailableAgent).toHaveBeenCalledWith('uuid_call_12345');
      expect(mockPlivoService.setCallAgent).toHaveBeenCalledWith('uuid_call_12345', 'agent_user_01');
      expect(res.set).toHaveBeenCalledWith('Content-Type', 'text/xml');
      expect(res.send).toHaveBeenCalled();
      expect(responseBody).toContain('Response');
      expect(responseBody).toContain('agent_endpoint_user_1');
    });

    it('EC-PLIVO-001 [EDGE CASE]: Handles fallback when no agents are currently available', async () => {
      mockUserService.findAndMarkAvailableAgent.mockResolvedValueOnce(null);

      const req = {
        body: {
          CallUUID: 'uuid_call_busy_999',
          From: '+919988776655',
        },
      } as any;

      let responseBody = '';
      const res = {
        set: vi.fn(),
        status: vi.fn().mockReturnThis(),
        send: vi.fn((content) => { responseBody = content; }),
      } as any;

      await controller.answer(req, res);

      expect(mockPlivoService.setCallAgent).not.toHaveBeenCalled();
      expect(res.send).toHaveBeenCalled();
      expect(responseBody).toContain('All agents are busy');
    });

    it('EC-PLIVO-002 [EDGE CASE]: Parses CallUUID from query string when body is empty', async () => {
      const req = {
        body: {},
        query: {
          CallUUID: 'uuid_query_stream_777',
          From: '+918888888888',
        },
      } as any;

      const res = {
        set: vi.fn(),
        status: vi.fn().mockReturnThis(),
        send: vi.fn(),
      } as any;

      await controller.answer(req, res);

      expect(mockUserService.findAndMarkAvailableAgent).toHaveBeenCalledWith('uuid_query_stream_777');
    });
  });
});
