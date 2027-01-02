import {env} from '#root/utils/env.js';

/** Accepts a domain with or without https:// and a trailing slash. */
const httpsUrl = (domain: string): string =>
  `https://${domain.replace(/^https?:\/\//, '').replace(/\/+$/, '')}`;

export const emailConfig = {
  BACKUP_NOTIFICATION_EMAIL: env('BACKUP_NOTIFICATION_EMAIL') || null,
  EMAIL_USER: env('EMAIL_USER') || null,
  EMAIL_PASS: env('EMAIL_PASS') || null,
  RESPONSE_ADHERENCE_REPORT_EMAILS: env('RESPONSE_ADHERENCE_REPORT_EMAILS') || null,
  RESPONSE_ADHERENCE_REPORT_CC: env('RESPONSE_ADHERENCE_REPORT_CC') || null,
  PAE_MILESTONE_REPORT_EMAILS: env('PAE_MILESTONE_REPORT_EMAILS') || null,
  PAE_MILESTONE_REPORT_CC: env('PAE_MILESTONE_REPORT_CC') || null,
  // Zoho Mail API over HTTPS. The names match ai/ajrasakha/hugging-face-sync, so values can be shared.
  zohoMail: {
    accountsDomain: httpsUrl(env('ZOHO_ACCOUNTS_DOMAIN') || 'accounts.zoho.in'),
    apiDomain: httpsUrl(env('ZOHO_MAIL_API_DOMAIN') || 'mail.zoho.in'),
    // ZOHO_CLIENT_ID/SECRET also serve the testers dashboard; set the MAIL ones if that client differs.
    clientId: env('ZOHO_MAIL_CLIENT_ID') || env('ZOHO_CLIENT_ID') || null,
    clientSecret: env('ZOHO_MAIL_CLIENT_SECRET') || env('ZOHO_CLIENT_SECRET') || null,
    refreshToken: env('ZOHO_MAIL_REFRESH_TOKEN') || null,
    accountId: env('ZOHO_MAIL_ACCOUNT_ID') || null,
    from: env('ALERT_EMAIL_FROM') || null,
  },
  ACTIVITY_REPORT_CC: env('ACTIVITY_REPORT_CC') || env('INDIVIDUAL_REPORT_CC') || null,
};
