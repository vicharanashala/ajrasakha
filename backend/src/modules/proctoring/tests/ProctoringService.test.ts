import 'reflect-metadata';
import {MongoClient} from 'mongodb';
import {MongoMemoryServer} from 'mongodb-memory-server';
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';
import {appConfig} from '#root/config/app.js';
import {ProctoringRepository} from '../repositories/ProctoringRepository.js';
import {ProctoringService} from '../services/ProctoringService.js';

const MINUTE = 60_000;
const expert: any = {_id: '664f00000000000000000060', role: 'expert', email: 'Expert@Example.org'};
const session = {camera: 'on' as const, screen: 'shared' as const, consentVersion: 'v1'};

describe('ProctoringService', () => {
  let server: MongoMemoryServer;
  let client: MongoClient;
  let service: ProctoringService;
  const original = {...appConfig.proctoring};

  const wait = (minutes: number) => vi.setSystemTime(Date.now() + minutes * MINUTE);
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
    Object.assign(appConfig.proctoring, {enabled: true, exemptEmails: []});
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
    appConfig.proctoring.enabled = false;
    expect((await service.getState(expert)).enabled).toBe(false);
    await expect(service.startSession(expert, session)).rejects.toThrow('not enabled');
    await expect(service.reportIncident(expert, 300)).rejects.toThrow('not enabled');
  });

  it('leaves out only the exempt accounts', async () => {
    appConfig.proctoring.exemptEmails = ['expert@example.org'];
    expect((await service.getState(expert)).enabled).toBe(false);
    await expect(service.startSession(expert, session)).rejects.toThrow('not enabled');
    const someoneElse = {...expert, email: 'other@example.org'};
    expect((await service.getState(someoneElse)).enabled).toBe(true);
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
    client.db('test').collection('proctoring_incidents').find().toArray();

  it('saves only when the person left and when they came back', async () => {
    await service.startSession(expert, session);
    const leftAt = new Date();
    wait(5);
    expect((await service.reportIncident(expert, 300)).incidentSince).toEqual(leftAt);
    wait(1);
    await service.reportIncident(expert, 360);
    wait(1);
    const backAt = new Date();
    expect((await service.endIncident(expert)).incidentSince).toBeNull();
    wait(1);
    await service.endIncident(expert);

    const [incident, ...others] = await incidents();
    expect(others).toEqual([]);
    expect(incident).toMatchObject({startedAt: leftAt, endedAt: backAt});
    expect(Object.keys(incident).sort()).toEqual(
      ['_id', 'endedAt', 'lastAwayAt', 'sessionId', 'startedAt', 'userId'],
    );
  });

  it('counts each absence as its own incident', async () => {
    await service.startSession(expert, session);
    for (let i = 0; i < 3; i++) {
      wait(5);
      await service.reportIncident(expert, 300);
      await service.endIncident(expert);
    }
    expect(await incidents()).toHaveLength(3);
  });

  it('opens a single incident when several tabs report at once', async () => {
    await service.startSession(expert, session);
    wait(5);
    await Promise.all(Array.from({length: 8}, () => service.reportIncident(expert, 300)));
    expect(await incidents()).toHaveLength(1);
  });

  it('never starts an incident before monitoring started', async () => {
    await service.startSession(expert, session);
    const startedAt = new Date();
    wait(1);
    await service.reportIncident(expert, 3600);
    expect((await incidents())[0].startedAt).toEqual(startedAt);
  });

  it('ends an abandoned incident when the person was last known to be away', async () => {
    await service.startSession(expert, session);
    wait(5);
    await service.reportIncident(expert, 300);
    const lastAwayAt = new Date();
    wait(600);
    await service.startSession(expert, session);
    expect((await incidents())[0].endedAt).toEqual(lastAwayAt);
  });

  it('does not report anyone during a break', async () => {
    await service.startSession(expert, session);
    await service.startBreak(expert, {minutes: 10, reason: 'tea'});
    await service.reportIncident(expert, 300);
    expect(await incidents()).toEqual([]);
  });

  it('caps one break at 60 minutes including extensions', async () => {
    await service.startSession(expert, session);
    await service.startBreak(expert, {minutes: 50, reason: 'lunch'});
    await service.extendBreak(expert, 10);
    await expect(service.extendBreak(expert, 1)).rejects.toThrow('at most 60 minutes');
  });

  it('adds up the break minutes of the day without blocking more breaks', async () => {
    await service.startSession(expert, session);
    for (const minutes of [60, 35]) {
      await service.startBreak(expert, {minutes, reason: 'other'});
      wait(minutes);
      await service.endBreak(expert);
    }
    expect((await service.getState(expert)).breakMinutesUsedToday).toBe(95);
    const state = await service.startBreak(expert, {minutes: 5, reason: 'tea'});
    expect(state.activeBreak).not.toBeNull();
  });
});
