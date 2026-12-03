import crypto from 'crypto';
import { ANNAM_LOGO_CID, annamLogoDataUri } from '#root/utils/emailAssets.js';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Checks if a given role is eligible for email verification.
 * Target roles: farmer, district coordinator, block coordinator, village coordinator.
 */
export function isEmailVerificationEligibleRole(role?: string): boolean {
  if (!role) return true; // Default role when not specified is FARMER
  const normalized = role.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return [
    'farmer',
    'district_coordinator',
    'block_coordinator',
    'village_coordinator',
    'village_volunteer',
  ].includes(normalized);
}

/**
 * Exception rule: If email starts with 'rup' (case-insensitive), verification email must NOT be sent.
 */
export function isRupExceptionEmail(email: string): boolean {
  if (!email) return false;
  return email.trim().toLowerCase().startsWith('rup');
}

/**
 * Generates a cryptographically secure random token (64 hex characters),
 * its SHA-256 hash for secure database storage, and a 15-minute expiry timestamp.
 */
export function generateEmailVerificationToken(expiresInMinutes = 15): {
  rawToken: string;
  tokenHash: string;
  expiresAt: Date;
} {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  const expiresAt = new Date(Date.now() + expiresInMinutes * 60 * 1000);

  return {
    rawToken,
    tokenHash,
    expiresAt,
  };
}

/**
 * Computes the SHA-256 hash of a provided raw token.
 */
export function hashVerificationToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken.trim()).digest('hex');
}

/**
 * Builds the responsive HTML body for the verification email.
 */
export function buildVerificationEmailHtml({
  name,
  verificationLink,
  expiresInMinutes = 15,
}: {
  name: string;
  verificationLink: string;
  expiresInMinutes?: number;
}): string {
  const safeName = escapeHtml(name?.trim() || 'User');
  const safeLink = escapeHtml(verificationLink);

  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Verify your email address</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f4f5f7; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #1f2937;">
  <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="background-color: #f4f5f7; padding: 36px 16px;">
    <tr>
      <td align="center">
        <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="max-width: 560px; margin: 0 auto;">

          <!-- Company Logo -->
          <tr>
            <td style="padding: 0 0 22px 0; text-align: center;">
              <img src="cid:${ANNAM_LOGO_CID}" alt="annam.ai" style="height: 44px; width: auto; max-width: 100%; display: inline-block; border: 0;" />
            </td>
          </tr>

          <!-- Main Card -->
          <tr>
            <td style="background-color: #ffffff; border-top: 4px solid #15803d; border-radius: 8px; box-shadow: 0 2px 6px rgba(0, 0, 0, 0.04); padding: 40px 40px 36px 40px;">
              <h1 style="margin: 0 0 24px 0; font-size: 22px; font-weight: 700; color: #123c29; letter-spacing: -0.3px;">
                Verify your email address
              </h1>

              <p style="margin: 0 0 18px 0; font-size: 15px; line-height: 1.6; color: #374151;">
                Hi ${safeName},
              </p>

              <p style="margin: 0 0 26px 0; font-size: 15px; line-height: 1.6; color: #374151;">
                An account has been created for you on <strong>AjraSakha | annam.ai</strong>. Please confirm your email address to activate your account.
              </p>

              <!-- CTA Button -->
              <table cellpadding="0" cellspacing="0" role="presentation" style="margin: 0 0 28px 0;">
                <tr>
                  <td style="background-color: #15803d; border-radius: 6px;">
                    <a href="${safeLink}"
                       style="display: inline-block; padding: 12px 28px; color: #ffffff; text-decoration: none; font-size: 15px; font-weight: 600; border-radius: 6px;">
                      Verify Email
                    </a>
                  </td>
                </tr>
              </table>

              <!-- Expiry & Fallback Link -->
              <p style="margin: 0 0 12px 0; font-size: 13.5px; line-height: 1.6; color: #4b5563;">
                This link expires in ${expiresInMinutes} minutes. If the button doesn't work, copy and paste this URL into your browser:
              </p>
              <p style="margin: 0 0 28px 0; font-size: 13px; line-height: 1.5; word-break: break-all;">
                <a href="${safeLink}" style="color: #15803d; text-decoration: underline;">${safeLink}</a>
              </p>

              <!-- Divider -->
              <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 0 0 24px 0;" />

              <p style="margin: 0 0 18px 0; font-size: 13.5px; line-height: 1.6; color: #4b5563;">
                If you didn't request this account, you can safely ignore this email.
              </p>

              <p style="margin: 0; font-size: 14px; line-height: 1.6; color: #374151;">
                Best regards,<br />
                The AjraSakha | annam.ai Team
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding: 24px 16px 0 16px; text-align: center;">
              <p style="margin: 0; font-size: 12px; color: #9ca3af; line-height: 1.5;">
                © ${new Date().getFullYear()} AjraSakha | annam.ai. All rights reserved.
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
  `.trim();
}

/**
 * Renders an interactive, branded HTML page to display the email verification outcome in the browser.
 */
export function renderVerificationResultHtml({
  success,
  message,
  loginUrl,
}: {
  success: boolean;
  message: string;
  loginUrl: string;
}): string {
  const iconSvg = success
    ? `<div style="width: 68px; height: 68px; background-color: #dcfce7; border-radius: 50%; display: flex; align-items: center; justify-content: center; margin: 0 auto 20px auto;">
        <svg style="width: 34px; height: 34px; color: #15803d;" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.5">
          <path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7" />
        </svg>
      </div>`
    : `<div style="width: 68px; height: 68px; background-color: #fee2e2; border-radius: 50%; display: flex; align-items: center; justify-content: center; margin: 0 auto 20px auto;">
        <svg style="width: 34px; height: 34px; color: #dc2626;" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.5">
          <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
        </svg>
      </div>`;

  const title = success ? 'Email Verified Successfully!' : 'Verification Failed';
  const buttonText = success ? 'Proceed to Login' : 'Go to Login';
  const buttonBg = success ? '#15803d' : '#4b5563';
  const logoDataUri = annamLogoDataUri();

  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title} - AjraSakha | annam.ai</title>
  <style>
    body {
      margin: 0;
      padding: 0;
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      background-color: #f4f5f7;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
      color: #1f2937;
    }
    .logo-wrap {
      margin-bottom: 22px;
      text-align: center;
    }
    .logo-wrap img {
      height: 44px;
      width: auto;
    }
    .card {
      background: #ffffff;
      max-width: 460px;
      width: 90%;
      margin: 0 20px;
      padding: 40px 32px;
      border-top: 4px solid #15803d;
      border-radius: 10px;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.05);
      text-align: center;
    }
    .btn {
      display: inline-block;
      margin-top: 22px;
      background-color: ${buttonBg};
      color: #ffffff;
      text-decoration: none;
      padding: 12px 30px;
      border-radius: 6px;
      font-size: 15px;
      font-weight: 600;
      transition: opacity 0.15s ease;
    }
    .btn:hover {
      opacity: 0.92;
    }
    .footer {
      margin-top: 24px;
      font-size: 12px;
      color: #9ca3af;
      text-align: center;
    }
  </style>
</head>
<body>
  <div class="logo-wrap">
    <img src="${logoDataUri}" alt="annam.ai" />
  </div>
  <div class="card">
    ${iconSvg}
    <h1 style="margin: 0 0 12px 0; font-size: 22px; font-weight: 700; color: #123c29;">
      ${title}
    </h1>
    <p style="margin: 0 0 20px 0; font-size: 15px; line-height: 1.6; color: #4b5563;">
      ${escapeHtml(message)}
    </p>
    <a href="${escapeHtml(loginUrl)}" class="btn">
      ${buttonText}
    </a>
  </div>
  <p class="footer">
    © ${new Date().getFullYear()} AjraSakha | annam.ai. All rights reserved.
  </p>
</body>
</html>
  `.trim();
}
