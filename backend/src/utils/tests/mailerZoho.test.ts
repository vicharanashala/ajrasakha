import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const sendMail = vi.hoisted(() => vi.fn());
vi.mock('nodemailer', () => ({default: {createTransport: () => ({sendMail})}}));

const ZOHO_ENV = {
  ZOHO_CLIENT_ID: 'client',
  ZOHO_CLIENT_SECRET: 'top-secret',
  ZOHO_MAIL_REFRESH_TOKEN: 'refresh-secret',
  ZOHO_MAIL_ACCOUNT_ID: '123',
  ALERT_EMAIL_FROM: 'noreply@example.org',
  ZOHO_ACCOUNTS_DOMAIN: 'https://accounts.zoho.in/',
  ZOHO_MAIL_API_DOMAIN: 'https://mail.zoho.in',
  ZOHO_MAIL_CLIENT_ID: '',
  ZOHO_MAIL_CLIENT_SECRET: '',
};
const reply = (body: object, status = 200) => new Response(JSON.stringify(body), {status});
const token = (value = 'token-1') => reply({access_token: value, expires_in: 3600});
const sent = () => reply({status: {code: 200}});

describe('sendEmailNotification', () => {
  const fetchMock = vi.fn();
  const loadMailer = async () => (await import('../mailer.js')).sendEmailNotification;
  const urls = () => fetchMock.mock.calls.map(([url]) => url);

  beforeEach(() => {
    // Fresh modules give each test its own settings and an empty token cache.
    vi.resetModules();
    vi.resetAllMocks();
    vi.stubGlobal('fetch', fetchMock);
    Object.entries({...ZOHO_ENV, EMAIL_USER: 'smtp@example.org', EMAIL_PASS: 'pass'}).forEach(
      ([key, value]) => vi.stubEnv(key, value),
    );
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('sends over HTTPS and never touches SMTP when Zoho is configured', async () => {
    fetchMock.mockResolvedValueOnce(token()).mockResolvedValueOnce(sent());
    const send = await loadMailer();
    await send(['a@example.org', 'b@example.org'], 'Your code', 'text', '<b>123456</b>');

    expect(urls()).toEqual([
      'https://accounts.zoho.in/oauth/v2/token',
      'https://mail.zoho.in/api/accounts/123/messages',
    ]);
    const request = fetchMock.mock.calls[1][1];
    expect(request.headers.Authorization).toBe('Zoho-oauthtoken token-1');
    expect(JSON.parse(request.body)).toEqual({
      fromAddress: 'noreply@example.org',
      toAddress: 'a@example.org,b@example.org',
      subject: 'Your code',
      content: '<b>123456</b>',
      mailFormat: 'html',
    });
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('reuses the token, then renews it before it expires', async () => {
    vi.useFakeTimers({toFake: ['Date']});
    fetchMock.mockImplementation(async (url: string) => (url.includes('/oauth/') ? token() : sent()));
    const send = await loadMailer();
    await send('a@example.org', 's', 't', 'h');
    await send('a@example.org', 's', 't', 'h');
    expect(urls().filter(url => url.includes('/oauth/'))).toHaveLength(1);
    vi.setSystemTime(Date.now() + 56 * 60 * 1000);
    await send('a@example.org', 's', 't', 'h');
    expect(urls().filter(url => url.includes('/oauth/'))).toHaveLength(2);
  });

  it('asks for one token when several emails are sent at once', async () => {
    fetchMock.mockImplementation(async (url: string) => (url.includes('/oauth/') ? token() : sent()));
    const send = await loadMailer();
    await Promise.all([1, 2, 3].map(() => send('a@example.org', 's', 't', 'h')));
    expect(urls().filter(url => url.includes('/oauth/'))).toHaveLength(1);
  });

  it('retries once with a new token after a 401', async () => {
    fetchMock
      .mockResolvedValueOnce(token('old'))
      .mockResolvedValueOnce(reply({}, 401))
      .mockResolvedValueOnce(token('new'))
      .mockResolvedValueOnce(sent());
    await (await loadMailer())('a@example.org', 's', 't', 'h');
    expect(fetchMock.mock.calls[3][1].headers.Authorization).toBe('Zoho-oauthtoken new');
  });

  it.each([
    ['the token request', [reply({error: 'invalid_code'})], 'invalid_code'],
    ['the email', [token(), reply({status: {code: 400, description: 'Invalid Input'}}, 400)], 'Invalid Input'],
  ])('throws without leaking secrets when Zoho rejects %s', async (_name, replies, reason) => {
    replies.forEach(response => fetchMock.mockResolvedValueOnce(response));
    const send = await loadMailer();
    const error = await send('a@example.org', 's', 't', 'h').catch((e: Error) => e);
    expect(String(error)).toContain(reason);
    expect(String(error)).not.toMatch(/secret|token-1/);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('uploads attachments first and refers to them in the email', async () => {
    const stored = {storeName: 's', attachmentPath: '/compose/1.jpg', attachmentName: '1.jpg'};
    fetchMock
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(reply({status: {code: 200}, data: {...stored, url: 'x'}}))
      .mockResolvedValueOnce(sent());
    const {sendZohoMail} = await import('../zohoMail.js');
    await sendZohoMail({
      to: 'a@example.org',
      cc: ['team@example.org'],
      subject: 's',
      content: 'h',
      format: 'html',
      attachments: [{filename: 'a b.jpg', content: Buffer.from('picture')}],
    });
    expect(urls()[1]).toBe(
      'https://mail.zoho.in/api/accounts/123/messages/attachments?fileName=a%20b.jpg',
    );
    expect(Buffer.from(fetchMock.mock.calls[1][1].body).toString()).toBe('picture');
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toMatchObject({
      ccAddress: 'team@example.org',
      attachments: [stored],
    });
  });

  it('does not send the email when an attachment is refused', async () => {
    fetchMock.mockResolvedValueOnce(token()).mockResolvedValueOnce(reply({status: {code: 500}}, 500));
    const {sendZohoMail} = await import('../zohoMail.js');
    await expect(
      sendZohoMail({
        to: 'a@example.org',
        subject: 's',
        content: 'h',
        format: 'html',
        attachments: [{filename: 'a.jpg', content: Buffer.from('x')}],
      }),
    ).rejects.toThrow('rejected');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps using SMTP when Zoho is not configured', async () => {
    vi.stubEnv('ZOHO_MAIL_REFRESH_TOKEN', '');
    await (await loadMailer())('a@example.org', 's', 't', 'h');
    expect(sendMail).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
