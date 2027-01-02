import {emailConfig} from '#root/config/mail.js';

const REQUEST_TIMEOUT_MS = 15_000;
/** Renew early so a token cannot expire while an email is being sent. */
const TOKEN_EXPIRY_MARGIN_MS = 5 * 60 * 1000;

let cachedToken: {value: string; expiresAt: number} | null = null;
let pendingToken: Promise<string> | null = null;

/** True when every setting needed to send through the Zoho Mail API is present. */
export function isZohoMailConfigured(): boolean {
  const {clientId, clientSecret, refreshToken, accountId, from} = emailConfig.zohoMail;
  return Boolean(clientId && clientSecret && refreshToken && accountId && from);
}

/** POSTs to Zoho and parses the reply. Errors never include the request, which holds secrets. */
async function post(url: string, init: RequestInit): Promise<{status: number; body: any}> {
  const response = await fetch(url, {
    ...init,
    method: 'POST',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const body = await response.json().catch(() => null);
  return {status: response.status, body};
}

async function requestAccessToken(): Promise<string> {
  const {accountsDomain, clientId, clientSecret, refreshToken} = emailConfig.zohoMail;
  const {status, body} = await post(`${accountsDomain}/oauth/v2/token`, {
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
    }),
  });
  if (!body?.access_token) {
    throw new Error(
      `Zoho Mail did not return an access token (HTTP ${status}, ${body?.error ?? 'no error code'})`,
    );
  }
  const lifetimeMs = (Number(body.expires_in) || 3600) * 1000;
  cachedToken = {
    value: body.access_token,
    expiresAt: Date.now() + lifetimeMs - TOKEN_EXPIRY_MARGIN_MS,
  };
  return body.access_token;
}

/** Reuses the token until it expires, because Zoho limits how often new ones can be requested. */
async function getAccessToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now()) return cachedToken.value;
  pendingToken ??= requestAccessToken().finally(() => {
    pendingToken = null;
  });
  return pendingToken;
}

/**
 * Sends an email through the Zoho Mail API over HTTPS, for hosts that block SMTP ports
 * (DigitalOcean does). Same approach as ai/ajrasakha/hugging-face-sync/email_service.py.
 */
export async function sendZohoMail(mail: {
  to: string | string[];
  cc?: string[];
  subject: string;
  content: string;
  format: 'html' | 'plaintext';
  attachments?: {filename: string; content: Buffer}[];
}): Promise<void> {
  const attachments: unknown[] = [];
  for (const {filename, content} of mail.attachments ?? []) {
    // Zoho stores the file first; the email then refers to the stored copy.
    const data = await postToAccount(
      `/messages/attachments?fileName=${encodeURIComponent(filename)}`,
      'application/octet-stream',
      new Uint8Array(content),
    );
    const {storeName, attachmentPath, attachmentName} = (Array.isArray(data) ? data[0] : data) ?? {};
    if (!attachmentPath) throw new Error('Zoho Mail did not store the attachment');
    attachments.push({storeName, attachmentPath, attachmentName});
  }

  await postToAccount(
    '/messages',
    'application/json',
    JSON.stringify({
      fromAddress: emailConfig.zohoMail.from,
      toAddress: Array.isArray(mail.to) ? mail.to.join(',') : mail.to,
      ...(mail.cc?.length && {ccAddress: mail.cc.join(',')}),
      subject: mail.subject,
      content: mail.content,
      mailFormat: mail.format,
      ...(attachments.length && {attachments}),
    }),
  );
}

/** POSTs to the sending mailbox and returns Zoho's data, or throws with Zoho's reason. */
async function postToAccount(
  path: string,
  contentType: string,
  body: RequestInit['body'],
): Promise<any> {
  const {apiDomain, accountId} = emailConfig.zohoMail;
  const send = async () =>
    post(`${apiDomain}/api/accounts/${accountId}${path}`, {
      headers: {
        Accept: 'application/json',
        'Content-Type': contentType,
        Authorization: `Zoho-oauthtoken ${await getAccessToken()}`,
      },
      body,
    });

  let result = await send();
  if (result.status === 401) {
    // The cached token was revoked before it expired, so try once more with a new one.
    cachedToken = null;
    result = await send();
  }
  if (result.body?.status?.code !== 200) {
    const reason = result.body?.data?.errorCode ?? result.body?.status?.description ?? 'no reason given';
    throw new Error(`Zoho Mail rejected the email (HTTP ${result.status}, ${reason})`);
  }
  return result.body.data;
}
