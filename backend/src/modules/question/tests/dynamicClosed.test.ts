import 'reflect-metadata';
import {describe, it, expect, beforeEach, vi} from 'vitest';
import {QuestionService} from '../services/QuestionService.js';

// ── Mocks ─────────────────────────────────────────────────────────────────────

const QUESTION_ID = '664f00000000000000000010';

const mockQuestionRepo = {
  getById: vi.fn(),
  updateQuestion: vi.fn().mockResolvedValue({modifiedCount: 1}),
  updateThreadId: vi.fn(),
};

const mockAnswerRepo = {
  getByQuestionId: vi.fn().mockResolvedValue([]),
};

const mockUserRepo = {
  removeAssignedQuestionFromAllModerators: vi.fn().mockResolvedValue(undefined),
};

// QuestionService constructor order:
// aiService, accAgentService, contextRepo, questionRepo, userRepo,
// questionSubmissionRepo, requestRepository, answerRepo, notificationRepository,
// notificationService, reRouteRepository, duplicateQuestionRepository,
// cropRepository, chatbotRepository, mongoDatabase, userService, auditTrailsService
function buildService(): QuestionService {
  return new QuestionService(
    {} as any, // aiService
    {} as any, // contextRepo
    mockQuestionRepo as any, // questionRepo
    mockUserRepo as any, // userRepo
    {} as any, // questionSubmissionRepo
    {} as any, // requestRepository
    mockAnswerRepo as any, // answerRepo
    {} as any, // notificationService
    {} as any, // reRouteRepository
    {} as any, // duplicateQuestionRepository
    {} as any, // cropRepository
    {} as any, // chatbotRepository
    {} as any, // mongoDatabase
    {} as any, // userService
    {createAuditTrail: vi.fn()} as any, // auditTrailsService
    {} as any, // feedbackRepo
    {} as any, // questionReportService
    {} as any, // paeValidationService
    {} as any, // feedbackService
    {} as any, // questionAiService
    {} as any, // duplicateService
    {} as any, // queueService
    {
      freeRoleAssigneeOnStatusChange: vi.fn(),
      runGateKeeperAuditorQueueCron: vi.fn().mockResolvedValue(undefined),
    } as any, // roleAssigneeService
    {} as any, // allocationService
    {runModeratorQueueCron: vi.fn().mockResolvedValue(undefined)} as any, // moderatorQueueService
    {} as any, // maintenanceService
  );
}

describe('QuestionService.updateQuestion — workflow status transitions', () => {
  let service: QuestionService;

  beforeEach(() => {
    vi.clearAllMocks();
    mockQuestionRepo.updateQuestion.mockResolvedValue({modifiedCount: 1});
    mockAnswerRepo.getByQuestionId.mockResolvedValue([]);

    service = buildService();

    // Bypass MongoDB transaction — execute the callback directly with null session.
    vi.spyOn(service as any, '_withTransaction').mockImplementation((fn: any) =>
      fn(null),
    );
  });

  it('stamps isClosed and closedAt when a dynamic question is closed via Notify User (dynamic_closed)', async () => {
    mockQuestionRepo.getById.mockResolvedValue({
      _id: QUESTION_ID,
      status: 'dynamic',
    });

    await service.updateQuestion(QUESTION_ID, {status: 'dynamic_closed'} as any);

    const [, persistedUpdates] = mockQuestionRepo.updateQuestion.mock.calls[0];
    expect(persistedUpdates.status).toBe('dynamic_closed');
    expect(persistedUpdates.isClosed).toBe(true);
    expect(persistedUpdates.closedAt).toBeInstanceOf(Date);
  });

  it('moves a duplicate question to auditor_review when pushed to the Auditor', async () => {
    mockQuestionRepo.getById.mockResolvedValue({
      _id: QUESTION_ID,
      status: 'duplicate',
    });

    await service.updateQuestion(QUESTION_ID, {status: 'auditor_review'} as any);

    const [, persistedUpdates] = mockQuestionRepo.updateQuestion.mock.calls[0];
    // Push to Auditor now sets the status to auditor_review (no special revert).
    expect(persistedUpdates.status).toBe('auditor_review');
    expect(persistedUpdates.isClosed).toBeUndefined();
    expect(persistedUpdates.closedAt).toBeUndefined();
  });

  it('moves a dynamic question to auditor_review when pushed to the Auditor', async () => {
    mockQuestionRepo.getById.mockResolvedValue({
      _id: QUESTION_ID,
      status: 'dynamic',
    });

    await service.updateQuestion(QUESTION_ID, {status: 'auditor_review'} as any);

    const [, persistedUpdates] = mockQuestionRepo.updateQuestion.mock.calls[0];
    expect(persistedUpdates.status).toBe('auditor_review');
    expect(persistedUpdates.isClosed).toBeUndefined();
    expect(persistedUpdates.closedAt).toBeUndefined();
  });

  it('stamps isClosed and closedAt when a static_dynamic question is closed via Notify User (dynamic_closed)', async () => {
    mockQuestionRepo.getById.mockResolvedValue({
      _id: QUESTION_ID,
      status: 'static_dynamic',
    });

    await service.updateQuestion(QUESTION_ID, {status: 'dynamic_closed'} as any);

    const [, persistedUpdates] = mockQuestionRepo.updateQuestion.mock.calls[0];
    expect(persistedUpdates.status).toBe('dynamic_closed');
    expect(persistedUpdates.isClosed).toBe(true);
    expect(persistedUpdates.closedAt).toBeInstanceOf(Date);
  });

  it('moves a static_dynamic question to auditor_review when pushed to the Auditor', async () => {
    mockQuestionRepo.getById.mockResolvedValue({
      _id: QUESTION_ID,
      status: 'static_dynamic',
    });

    await service.updateQuestion(QUESTION_ID, {status: 'auditor_review'} as any);

    const [, persistedUpdates] = mockQuestionRepo.updateQuestion.mock.calls[0];
    expect(persistedUpdates.status).toBe('auditor_review');
    expect(persistedUpdates.isClosed).toBeUndefined();
    expect(persistedUpdates.closedAt).toBeUndefined();
  });

  it('does not stamp closedAt for a queue_progress cancel back to open', async () => {
    mockQuestionRepo.getById.mockResolvedValue({
      _id: QUESTION_ID,
      status: 'queue_progress',
    });

    await service.updateQuestion(QUESTION_ID, {status: 'open'} as any);

    const [, persistedUpdates] = mockQuestionRepo.updateQuestion.mock.calls[0];
    expect(persistedUpdates.status).toBe('open');
    expect(persistedUpdates.isClosed).toBeUndefined();
  });
});
