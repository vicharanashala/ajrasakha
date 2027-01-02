import 'reflect-metadata';
import {MongoClient, ObjectId} from 'mongodb';
import {MongoMemoryServer} from 'mongodb-memory-server';
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';
import {appConfig} from '#root/config/app.js';
import {ProctoringRepository} from '../repositories/ProctoringRepository.js';
import {ProctoringService} from '../services/ProctoringService.js';
import {CheckResult} from '../interfaces/IProctoring.js';
import {sendIncidentEmail} from '../utils/incidentEmail.js';

vi.mock('../utils/incidentEmail.js', () => ({sendIncidentEmail: vi.fn()}));

const MINUTE = 60_000;
const expert: any = {_id: '664f00000000000000000060', role: 'expert', email: 'Expert@Example.org'};
const session = {camera: 'on' as const, screen: 'shared' as const, consentVersion: 'v1'};
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

describe('ProctoringService', () => {
  let server: MongoMemoryServer;
  let client: MongoClient;
  let service: ProctoringService;
  const original = {...appConfig.proctoring};

  const flagTypes = async () =>
    (await client.db('test').collection('proctoring_flags').find().toArray()).map(f => f.type);
  const wait = (minutes: number) => vi.setSystemTime(Date.now() + minutes * MINUTE);
  const check = async (...results: CheckResult[]) => {
    let response;
    for (const result of results) {
      wait(1);
      response = await service.recordCheck(expert, result);
    }
    return response;
  };

  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    client = await MongoClient.connect(server.getUri());
  }, 120_000);
  afterAll(async () => {
    await client?.close();
    await server?.stop();
  });

  beforeEach(async () => {
    await client.db('test').dropDatabase();
    // Only the clock is faked; the MongoDB driver needs real timers. Noon IST avoids midnight.
    vi.useFakeTimers({toFake: ['Date'], now: new Date('2027-01-04T06:30:00Z')});
    Object.assign(appConfig.proctoring, {mode: 'shadow', incidentCc: []});
    vi.mocked(sendIncidentEmail).mockReset().mockResolvedValue(undefined);
    const database: any = {getCollection: async (name: string) => client.db('test').collection(name)};
    service = new ProctoringService(new ProctoringRepository(database));
  });
  afterEach(() => {
    vi.useRealTimers();
    Object.assign(appConfig.proctoring, original);
  });

  it.each([
    'admin', 'moderator', 'expert', 'pae_expert', 'tester', 'district_coordinator',
    'block_coordinator', 'village_volunteer', 'call_agent', 'gate_keeper', 'auditor',
  ])('monitors the %s role', async role => {
    const state = await service.startSession({...expert, role}, session);
    expect(state).toMatchObject({enabled: true, session: {camera: 'on'}});
  });

  it('refuses to record anything while off', async () => {
    appConfig.proctoring.mode = 'off';
    expect((await service.getState(expert)).enabled).toBe(false);
    await expect(service.startSession(expert, session)).rejects.toThrow('not enabled');
    await expect(service.recordCheck(expert, 'no_face')).rejects.toThrow('not enabled');
  });

  it('keeps one active session per expert and ends it at check-out', async () => {
    const first = await service.startSession(expert, session);
    const second = await service.startSession(expert, session);
    expect(second.session.id).not.toBe(first.session.id);
    const active = await client.db('test').collection('proctoring_sessions')
      .countDocuments({status: 'active'});
    expect(active).toBe(1);
    expect((await service.endSession(expert)).session).toBeNull();
  });

  const incidents = () =>
    client.db('test').collection('proctoring_flags').find({type: 'absent'}).toArray();
  const photos = () => client.db('test').collection('proctoring_photos').find().toArray();
  const photo = jpeg.toString('base64');
  const minutesLong = (incident: any) => (incident.endedAt - incident.createdAt) / MINUTE;

  it('keeps one incident open, with its pictures, until the person is back', async () => {
    await service.startSession(expert, session);
    const state = await service.reportIncident(expert, photo);
    expect(state.incidentSince).toEqual(new Date());
    wait(5);
    await service.reportIncident(expert, photo);
    wait(2);
    expect((await service.endIncident(expert)).incidentSince).toBeNull();
    await service.endIncident(expert);

    const [incident, ...others] = await incidents();
    expect(others).toEqual([]);
    expect(incident).toMatchObject({mode: 'shadow', email: 'skipped'});
    expect(minutesLong(incident)).toBe(7);
    const saved = await photos();
    expect(saved).toHaveLength(2);
    expect(saved[0].flagId).toEqual(incident._id);
    expect(saved[0].jpeg.buffer.equals(jpeg)).toBe(true);
    expect(saved[0].expiresAt - saved[0].createdAt).toBe(7 * 24 * 60 * MINUTE);
  });

  it('opens a single incident when two tabs report at once', async () => {
    await service.startSession(expert, session);
    await service.reportIncident(expert, photo);
    await Promise.all([service.reportIncident(expert, photo), service.reportIncident(expert, photo)]);
    expect(await incidents()).toHaveLength(1);
  });

  it('stops saving pictures at the limit', async () => {
    await service.startSession(expert, session);
    for (let i = 0; i < 14; i++) await service.reportIncident(expert, photo);
    expect(await photos()).toHaveLength(12);
  });

  it('ends an abandoned incident when the person was last known to be away', async () => {
    await service.startSession(expert, session);
    await service.reportIncident(expert, photo);
    wait(5);
    await service.reportIncident(expert, photo);
    wait(600);
    await service.startSession(expert, session);
    expect(minutesLong((await incidents())[0])).toBe(5);
  });

  it('does not report anyone during a break', async () => {
    await service.startSession(expert, session);
    await service.startBreak(expert, {minutes: 10, reason: 'tea'});
    await service.reportIncident(expert, photo);
    expect(await incidents()).toEqual([]);
  });

  it('ignores incidents from before they had an end time', async () => {
    await client.db('test').collection('proctoring_flags').insertOne({
      userId: new ObjectId(expert._id), type: 'absent', createdAt: new Date(),
    });
    await service.startSession(expert, session);
    expect((await service.getState(expert)).incidentSince).toBeNull();
    await service.reportIncident(expert, photo);
    expect(await incidents()).toHaveLength(2);
  });

  it('does not email anyone in shadow mode', async () => {
    await service.startSession(expert, session);
    await service.reportIncident(expert, photo);
    expect(sendIncidentEmail).not.toHaveBeenCalled();
  });

  it('emails the first picture when on, at most once in 30 minutes', async () => {
    Object.assign(appConfig.proctoring, {mode: 'on', incidentCc: ['team@example.org']});
    await service.startSession(expert, session);
    await service.reportIncident(expert, photo);
    await service.reportIncident(expert, photo);
    expect(sendIncidentEmail).toHaveBeenCalledTimes(1);
    expect(sendIncidentEmail).toHaveBeenCalledWith(
      expect.objectContaining({to: 'Expert@Example.org', cc: ['team@example.org'], jpeg}),
    );
    await vi.waitFor(async () => expect((await incidents())[0].email).toBe('sent'));

    await service.endIncident(expert);
    await service.reportIncident(expert, photo);
    expect((await incidents()).map(incident => incident.email)).toEqual(['sent', 'skipped']);
    await service.endIncident(expert);
    wait(31);
    await service.reportIncident(expert, photo);
    expect(sendIncidentEmail).toHaveBeenCalledTimes(2);
  });

  it('still records the incident when the email or the picture fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    appConfig.proctoring.mode = 'on';
    vi.mocked(sendIncidentEmail).mockRejectedValue(new Error('Zoho is down'));
    await service.startSession(expert, session);
    await service.reportIncident(expert, Buffer.from('not a jpeg').toString('base64'));
    await vi.waitFor(async () => expect((await incidents())[0].email).toBe('failed'));
    expect(await photos()).toEqual([]);
  });

  it('drops checks sent too close together', async () => {
    await service.startSession(expert, session);
    await check('no_face');
    await service.recordCheck(expert, 'no_face');
    await service.recordCheck(expert, 'no_face');
    expect(await client.db('test').collection('proctoring_checks').countDocuments()).toBe(1);
  });

  it('ignores checks during a break and judges only the ones after it', async () => {
    await service.startSession(expert, session);
    await check('multiple_faces');
    await service.startBreak(expert, {minutes: 10, reason: 'tea'});
    await check('multiple_faces', 'multiple_faces');
    await service.endBreak(expert);
    await check('multiple_faces');
    expect(await flagTypes()).toEqual([]);
    await check('multiple_faces');
    expect(await flagTypes()).toEqual(['multiple_people']);
  });

  it('allows a short grace period, then flags an overdue break', async () => {
    await service.startSession(expert, session);
    await service.startBreak(expert, {minutes: 5, reason: 'call'});
    wait(7);
    await service.endBreak(expert);
    expect(await flagTypes()).toEqual([]);
    await service.startBreak(expert, {minutes: 5, reason: 'call'});
    wait(9);
    await service.endBreak(expert);
    expect(await flagTypes()).toEqual(['break_overdue']);
  });

  it('caps one break at 60 minutes including extensions', async () => {
    await service.startSession(expert, session);
    await service.startBreak(expert, {minutes: 50, reason: 'lunch'});
    await service.extendBreak(expert, 10);
    await expect(service.extendBreak(expert, 1)).rejects.toThrow('at most 60 minutes');
  });

  it('flags more than 90 break minutes in a day but does not block the break', async () => {
    await service.startSession(expert, session);
    for (const minutes of [60, 35]) {
      await service.startBreak(expert, {minutes, reason: 'other'});
      wait(minutes);
      await service.endBreak(expert);
    }
    expect((await service.getState(expert)).breakMinutesUsedToday).toBe(95);
    expect(await flagTypes()).toEqual(['break_limit']);
    const state = await service.startBreak(expert, {minutes: 5, reason: 'tea'});
    expect(state.activeBreak).not.toBeNull();
  });

  it('sets checks to expire after 30 days', async () => {
    await service.startSession(expert, session);
    await check('one_face');
    const checks = client.db('test').collection('proctoring_checks');
    const [saved] = await checks.find().toArray();
    expect(saved.expiresAt - saved.createdAt).toBe(30 * 24 * 60 * MINUTE);
    const ttl = (await checks.indexes()).find(index => index.key.expiresAt);
    expect(ttl.expireAfterSeconds).toBe(0);
  });
});
