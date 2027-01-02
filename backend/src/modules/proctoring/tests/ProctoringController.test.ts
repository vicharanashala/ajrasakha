import 'reflect-metadata';
import {Container} from 'inversify';
import {createExpressServer, useContainer} from 'routing-controllers';
import request from 'supertest';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {InversifyAdapter} from '#root/inversify-adapter.js';
import {HttpErrorHandler} from '#root/shared/index.js';
import {ProctoringController} from '../controllers/ProctoringController.js';
import {PROCTORING_TYPES} from '../types.js';

const user = {_id: '664f00000000000000000060', role: 'expert', email: 'expert@example.org'};

describe('ProctoringController', () => {
  const service = {
    getState: vi.fn(),
    startSession: vi.fn(),
    recordCheck: vi.fn(),
    startBreak: vi.fn(),
    extendBreak: vi.fn(),
  };
  let app: any;

  beforeEach(() => {
    vi.resetAllMocks();
    const container = new Container();
    container.bind(PROCTORING_TYPES.ProctoringService).toConstantValue(service as any);
    container.bind(ProctoringController).toSelf();
    container.bind(HttpErrorHandler).toSelf();
    useContainer(new InversifyAdapter(container));
    app = createExpressServer({
      controllers: [ProctoringController],
      authorizationChecker: action => Boolean(action.request.headers.authorization),
      currentUserChecker: () => user,
      validation: true,
      middlewares: [HttpErrorHandler],
      defaultErrorHandler: false,
    });
  });

  const post = (path: string, body: object) =>
    request(app).post(`/proctoring${path}`).set('Authorization', 'Bearer token').send(body);

  it('requires a login', async () => {
    const response = await request(app).post('/proctoring/checks').send({result: 'no_face'});
    expect(response.status).toBe(401);
    expect(service.recordCheck).not.toHaveBeenCalled();
  });

  it('passes valid requests to the service as the logged-in user', async () => {
    service.recordCheck.mockResolvedValue({missedChecks: 1});
    const response = await post('/checks', {result: 'no_face', userId: 'someone-else'});
    expect(response.status).toBe(200);
    expect(response.body).toEqual({missedChecks: 1});
    expect(service.recordCheck).toHaveBeenCalledWith(user, 'no_face', undefined);
  });

  it.each([
    ['/checks', {result: 'asleep'}],
    ['/checks', {result: 'no_face', photo: '<script>'}],
    ['/sessions', {camera: 'on', screen: 'window', consentVersion: 'v1'}],
    ['/sessions', {camera: 'maybe', consentVersion: 'v1'}],
    ['/sessions', {camera: 'unavailable', consentVersion: 'v1'}],
    ['/sessions', {camera: 'on'}],
    ['/breaks', {minutes: 61, reason: 'tea'}],
    ['/breaks', {minutes: 0, reason: 'tea'}],
    ['/breaks', {minutes: 2.5, reason: 'tea'}],
    ['/breaks', {minutes: 5, reason: 'nap'}],
    ['/breaks/extend', {minutes: 'ten'}],
  ])('rejects an invalid body for %s: %j', async (path, body) => {
    expect((await post(path, body)).status).toBe(400);
    Object.values(service).forEach(method => expect(method).not.toHaveBeenCalled());
  });
});
