import {appConfig} from '#root/config/app.js';
import {IUser} from '#root/shared/interfaces/models.js';
import {sendEmailNotification} from '#root/utils/mailer.js';

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);

const formatTime = (date: Date) =>
  `${date.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
  })} IST`;

/** Worded neutrally, because the camera check can be wrong, for example in poor light. */
export function buildIncidentEmail(
  user: Pick<IUser, 'firstName' | 'lastName' | 'email'>,
  {startedAt, endedAt}: {startedAt: Date; endedAt: Date | null},
) {
  const name = [user.firstName, user.lastName].filter(Boolean).join(' ') || user.email;
  const from = formatTime(startedAt);
  const minutes = endedAt && Math.max(1, Math.round((endedAt.getTime() - startedAt.getTime()) / 60_000));
  const body = endedAt
    ? `<p>The incident has ended.</p>
  <p>Away from: <strong>${from}</strong><br>Until: <strong>${formatTime(endedAt)}</strong><br>Total: <strong>${minutes} ${minutes === 1 ? 'minute' : 'minutes'}</strong></p>`
    : `<p>The camera has not shown anyone since <strong>${from}</strong>, so an incident has started. It ends when you are back in front of your camera, and you will then get a second email.</p>
  <p>Before you leave your desk, please press <strong>Step away</strong>.</p>`;
  return {
    subject: `Ajrasakha: incident ${endedAt ? 'ended' : 'started'} for ${name.replace(/\s+/g, ' ')}`,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;max-width:520px;color:#1f2937;font-size:15px;line-height:1.6;">
  <p>Hello ${escapeHtml(name)},</p>
  ${body}
  <p style="color:#6b7280;font-size:13px;">This check is automatic and can be wrong, for example in poor light. If you were at your desk, please tell your moderator.</p>
</div>`,
  };
}

/** Emails the person and copies PROCTORING_INCIDENT_CC. Sent like the login codes. */
export async function sendIncidentEmail(
  user: IUser,
  incident: {startedAt: Date; endedAt: Date | null},
): Promise<void> {
  const {subject, html} = buildIncidentEmail(user, incident);
  const cc = appConfig.proctoring.incidentCc.filter(
    email => email.toLowerCase() !== user.email.toLowerCase(),
  );
  await sendEmailNotification(user.email, subject, '', html, cc);
}
