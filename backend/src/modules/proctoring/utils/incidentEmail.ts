import {sendEmailWithAttachment} from '#root/utils/mailer.js';
import {isZohoMailConfigured, sendZohoMail} from '#root/utils/zohoMail.js';
import {ABSENCE_SECONDS, INCIDENT_PHOTO_RETENTION_DAYS} from '../constants.js';

export interface IncidentEmail {
  to: string;
  cc: string[];
  name?: string;
  at: Date;
  jpeg: Buffer | null;
}

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);

const formatTime = (date: Date) =>
  date.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
  });

/** Worded neutrally, because the camera check can be wrong, for example in poor light. */
export function buildIncidentEmail({name, at, jpeg}: Pick<IncidentEmail, 'name' | 'at' | 'jpeg'>) {
  const time = `${formatTime(at)} IST`;
  const picture = jpeg
    ? `The picture from your camera at that moment is attached. We delete our copy after ${INCIDENT_PHOTO_RETENTION_DAYS} days.`
    : 'No picture could be taken for this incident.';
  return {
    subject: `Ajrasakha: we could not see you at your camera (${time})`,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;max-width:520px;color:#1f2937;font-size:15px;line-height:1.6;">
  <p>Hello${name ? ` ${escapeHtml(name)}` : ''},</p>
  <p>While you were working in the Ajrasakha review system, your camera did not show anyone for <strong>${ABSENCE_SECONDS.incident / 60} minutes</strong>. An incident was started at <strong>${time}</strong> and lasts until you are back in view.</p>
  <p>${picture}</p>
  <p>When you leave your desk, please press <strong>Step away</strong> first. Your camera then turns off and nothing is reported.</p>
  <p style="color:#6b7280;font-size:13px;">The check is automatic and can be wrong, for example in poor light. If you were at your desk, please tell your moderator.</p>
</div>`,
  };
}

export async function sendIncidentEmail(incident: IncidentEmail): Promise<void> {
  const {to, cc, jpeg} = incident;
  const {subject, html} = buildIncidentEmail(incident);
  const filename = `incident-${incident.at.toISOString().slice(0, 16).replace(/[:T]/g, '-')}.jpg`;
  if (!isZohoMailConfigured()) {
    // sendEmailWithAttachment needs a file, so an incident without a picture carries its text instead.
    await sendEmailWithAttachment(
      to,
      subject,
      html,
      jpeg ?? 'No picture could be taken.',
      jpeg ? filename : 'incident.txt',
      jpeg ? 'image/jpeg' : 'text/plain',
      undefined,
      cc,
    );
    return;
  }
  await sendZohoMail({
    to,
    cc,
    subject,
    content: html,
    format: 'html',
    attachments: jpeg ? [{filename, content: jpeg}] : [],
  });
}
