import 'reflect-metadata';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { runDuplicateCheckPipeline } from '../services/helpers/duplicatePipeline.js';
import { QuestionService } from '../services/QuestionService.js';
import { DuplicateService } from '../services/DuplicateService.js';
import { AddQuestionBodyDto } from '../classes/validators/QuestionVaidators.js';

vi.mock('../services/helpers/duplicatePipeline.js', () => ({
  runDuplicateCheckPipeline: vi.fn(),
}));

const QUESTION_ID = '664f00000000000000000001';
const USER_ID = '664f00000000000000000002';
const pipeline = vi.mocked(runDuplicateCheckPipeline);

const questionRepo = {
  addQuestion: vi.fn(),
  updateQuestion: vi.fn(),
  getById: vi.fn(),
};
const submissionRepo = { addSubmission: vi.fn(), getByQuestionId: vi.fn() };
const userRepo = {
  findModerators: vi.fn(),
  getSpecialTaskForceModerators: vi.fn(),
};
const notifications = { saveTheNotifications: vi.fn() };

const statuses = () =>
  questionRepo.updateQuestion.mock.calls.map(c => c[1].status).filter(Boolean);

beforeEach(() => {
  vi.resetAllMocks();
  questionRepo.addQuestion.mockResolvedValue({ _id: QUESTION_ID });
  userRepo.findModerators.mockResolvedValue([{ _id: 'moderator' }]);
  userRepo.getSpecialTaskForceModerators.mockResolvedValue([]);
  pipeline.mockResolvedValue({ isDuplicate: false });
});

describe('farmer chat questions — is_agri routing', () => {
  function buildService({ validThread = true } = {}) {
    const service = Object.create(QuestionService.prototype) as any;
    Object.assign(service, {
      questionRepo,
      questionSubmissionRepo: submissionRepo,
      userRepo,
      notificationService: notifications,
      aiService: { getEmbedding: vi.fn().mockResolvedValue({ embedding: [] }) },
      cropRepository: { findByNameOrAlias: vi.fn().mockResolvedValue(null) },
      roleAssigneeService: {
        runGateKeeperAuditorQueueCron: vi.fn().mockResolvedValue(undefined),
      },
    });
    service._withTransaction = (fn: any) => fn(null);
    service.validateTimeBoundQuestionThread = vi.fn().mockResolvedValue(
      validThread
        ? { isValid: true, data: { content: [] } }
        : { isValid: false, reason: 'THREAD_ID_MISSING' },
    );
    return service;
  }

  /** Runs the real addQuestion and waits for the background processing it starts. */
  async function add(extra: Record<string, unknown>, service = buildService()) {
    const background = vi.spyOn(service, 'processQuestionInBackground');
    await service.addQuestion(USER_ID, {
      question: 'How should I feed my cow?',
      source: 'AJRASAKHA',
      threadId: 'thread-1',
      details: {
        state: 'Punjab',
        district: 'Ludhiana',
        crop: 'all',
        season: 'General',
        domain: ['General'],
      },
      ...extra,
    });
    await vi.waitFor(() => expect(background).toHaveBeenCalled());
    await background.mock.results[0].value;
  }

  it.each(['AJRASAKHA', 'WHATSAPP'])(
    'sends is_agri=false from %s to non_agri without checks or alerts',
    async source => {
      await add({ is_agri: false, source });

      expect(questionRepo.addQuestion.mock.calls[0][0].is_agri).toBe(false);
      expect(statuses()).toEqual(['non_agri']);
      expect(pipeline).not.toHaveBeenCalled();
      expect(notifications.saveTheNotifications).not.toHaveBeenCalled();
    },
  );

  it('keeps is_agri=true in the normal flow', async () => {
    await add({ is_agri: true });

    expect(questionRepo.addQuestion.mock.calls[0][0].is_agri).toBe(true);
    expect(pipeline).toHaveBeenCalledOnce();
    expect(statuses()).toEqual(['open']);
  });

  it('leaves a missing is_agri to the existing checks', async () => {
    await add({});

    expect(questionRepo.addQuestion.mock.calls[0][0]).not.toHaveProperty('is_agri');
    expect(pipeline).toHaveBeenCalledOnce();
    expect(statuses()).toEqual(['open']);
  });

  it('still hides test chats before looking at is_agri', async () => {
    await add({ is_agri: false }, buildService({ validThread: false }));

    expect(questionRepo.updateQuestion).toHaveBeenCalledWith(QUESTION_ID, {
      isTesting: true,
    });
    expect(statuses()).toEqual([]);
  });
});

describe('AddQuestionBodyDto.is_agri', () => {
  const errorsFor = async (is_agri: unknown) =>
    (await validate(plainToInstance(AddQuestionBodyDto, { is_agri }))).map(
      e => e.property,
    );

  it('accepts true, false and missing, and rejects anything else', async () => {
    expect(await errorsFor(true)).toEqual([]);
    expect(await errorsFor(false)).toEqual([]);
    expect(await errorsFor(undefined)).toEqual([]);
    expect(await errorsFor('maybe')).toEqual(['is_agri']);
  });
});

describe('manualCheckDuplicate — non-agri result', () => {
  async function check(status: string, queue: string[] = []) {
    const service = Object.create(DuplicateService.prototype) as any;
    Object.assign(service, {
      questionRepo,
      questionSubmissionRepo: submissionRepo,
      aiService: {},
    });
    questionRepo.getById.mockResolvedValue({ status, details: {} });
    submissionRepo.getByQuestionId.mockResolvedValue({ queue });
    pipeline.mockResolvedValue({ isDuplicate: false, isNonAgri: true });
    await service.manualCheckDuplicate(QUESTION_ID);
    return questionRepo.updateQuestion.mock.calls[0][1];
  }

  it.each(['pending', 'open', 'delayed'])(
    'moves an unassigned %s question to non_agri',
    async status => {
      expect(await check(status)).toEqual({
        status: 'non_agri',
        isDuplicateChecked: true,
      });
    },
  );

  it.each(['in-review', 'closed', 'pae_submitted'])(
    'leaves a %s question where it is',
    async status => {
      expect(await check(status)).toEqual({ isDuplicateChecked: true });
    },
  );

  it('leaves an open question alone once an expert has it', async () => {
    expect(await check('open', ['expert'])).toEqual({ isDuplicateChecked: true });
  });
});
