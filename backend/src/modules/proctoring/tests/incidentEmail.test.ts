import {describe, expect, it} from 'vitest';
import {buildIncidentEmail} from '../utils/incidentEmail.js';

describe('buildIncidentEmail', () => {
  const at = new Date('2027-01-04T06:30:00Z');

  it('uses Indian time, mentions the picture and escapes the name', () => {
    const {subject, html} = buildIncidentEmail({name: '<b>Asha</b>', at, jpeg: Buffer.from('x')});
    expect(subject).toMatch(/12:00 pm IST/i);
    expect(html).toContain('is attached');
    expect(html).not.toContain('<b>Asha');
  });

  it('says so when there is no picture', () => {
    expect(buildIncidentEmail({at, jpeg: null}).html).toContain('No picture could be taken');
  });
});
