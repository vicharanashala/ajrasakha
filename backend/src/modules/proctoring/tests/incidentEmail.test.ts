import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {appConfig} from '#root/config/app.js';
import {sendEmailNotification} from '#root/utils/mailer.js';
import {buildIncidentEmail, sendIncidentEmail} from '../utils/incidentEmail.js';

vi.mock('#root/utils/mailer.js', () => ({sendEmailNotification: vi.fn()}));

const user: any = {firstName: 'Asha', lastName: '<b>Rao</b>', email: 'asha@example.org'};
const startedAt = new Date('2027-01-04T06:30:00Z');

describe('incident emails', () => {
  const original = {...appConfig.proctoring};
  beforeEach(() => vi.mocked(sendEmailNotification).mockReset());
  afterEach(() => {
    Object.assign(appConfig.proctoring, original);
  });

  it('says when the incident started, in Indian time', () => {
    const {subject, html} = buildIncidentEmail(user, {startedAt, endedAt: null});
    expect(subject).toContain('incident started');
    expect(html).toMatch(/12:00\s*pm IST/i);
    expect(html).not.toContain('<b>Rao');
  });

  it('says when it ended and how long it took', () => {
    const endedAt = new Date('2027-01-04T06:42:00Z');
    const {subject, html} = buildIncidentEmail(user, {startedAt, endedAt});
    expect(subject).toContain('incident ended');
    expect(html).toMatch(/12:12\s*pm IST/i);
    expect(html).toContain('12 minutes');
  });

  it('copies the team, but never the same person twice', async () => {
    appConfig.proctoring.incidentCc = ['lead@example.org', 'Asha@example.org'];
    await sendIncidentEmail(user, {startedAt, endedAt: null});
    expect(sendEmailNotification).toHaveBeenCalledWith(
      'asha@example.org', expect.any(String), '', expect.any(String), ['lead@example.org'],
    );
  });
});
