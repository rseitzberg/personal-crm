import { beforeEach, describe, expect, test } from 'vitest';
import { parseCsv } from '../supabase/functions/crm/csv';
import { type Card, parseVcf, toCsv, toVcf } from '../web/src/files';
import { freshCrm } from './db';

const row = (t: { columns: string[]; rows: string[][] }, n = 0) => Object.fromEntries(t.columns.map((c, i) => [c, t.rows[n][i]]).filter(([, v]) => v));
const card = (lines: string[]) => ['BEGIN:VCARD', 'VERSION:3.0', ...lines, 'END:VCARD'].join('\r\n');
const cell = (key: string, value: string, label = key) => ({ key, label, value });
const nora: Card = {
  company: false, first: 'Nora', last: 'Vance; Jr, III', name: 'Nora Vance; Jr, III',
  cells: [cell('email', 'nora@vance.example'), cell('more_emails', 'n@home.example ::: nv@work.example'), cell('phone', '+1 312 555 0177'), cell('company', 'Vance Tools, Inc.'),
    cell('job_title', 'Owner'), cell('address', '1 Elm St, Springfield'), cell('birthday', '1985-04-12'), cell('lifecycle_stage', 'Lead', 'Stage'), cell('source', '', 'Source')],
};

describe('contact card files', () => {
  test('what is saved reads back the same', () => {
    const t = parseVcf(toVcf([nora]));
    expect(row(t)).toEqual({ 'First name': 'Nora', 'Last name': 'Vance; Jr, III', Company: 'Vance Tools, Inc.', 'Job title': 'Owner', Email: 'nora@vance.example',
      'Other emails': 'n@home.example ::: nv@work.example', Phone: '+1 312 555 0177', Address: '1 Elm St, Springfield', Birthday: '1985-04-12', Notes: 'Stage: Lead' });
  });

  test('long lines are folded and put back together', () => {
    const long = 'é'.repeat(200), vcf = toVcf([{ ...nora, cells: [cell('about', long, 'About')] }]);
    for (const line of vcf.split('\r\n')) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    expect(row(parseVcf(vcf)).Notes).toBe(`About: ${long}`);
  });

  test('cards the way phones write them', () => {
    const t = parseVcf([
      card(['N:Okafor;Maya;Ann;;', 'FN:Maya Ann Okafor', 'item1.EMAIL;type=INTERNET:maya@harborpoint.example', 'TEL;type=HOME:312 555 0101', 'TEL;type=CELL;type=pref:312 555 0102',
        'item1.ADR;type=HOME:;;9 Dock Rd;Chicago;IL;60601;USA', 'URL:https://maya.example', 'BDAY;X-APPLE-OMIT-YEAR=1604:1604-06-02', 'PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQSkZJRgAB', ' AQAAAQABAAD/2wBD', 'NOTE:Met at the fair\\nLikes tea']),
      'BEGIN:VCARD\nVERSION:2.1\nN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:M=C3=BCller;J=C3=BCr=\ngen\nTEL;CELL:312 555 0103\nEND:VCARD',
      'BEGIN:VCARD\nVERSION:4.0\nFN:Cher\nTEL;VALUE=uri;PREF=1:tel:+13125550104\nBDAY:19900201\nEND:VCARD',
      card(['N:;;;;', 'FN:Lane Ltd', 'ORG:Lane Ltd', 'X-ABSHOWAS:COMPANY', 'TEL:312 555 0199', 'URL:https://lane.example', 'EMAIL:hello@lane.example']),
      card(['VERSION:3.0']),
    ].join('\n'));
    expect(t.rows).toHaveLength(4);
    expect(row(t, 0)).toEqual({ 'First name': 'Maya Ann', 'Last name': 'Okafor', Email: 'maya@harborpoint.example', Phone: '312 555 0102', 'Other phones': '312 555 0101',
      Address: '9 Dock Rd, Chicago, IL, 60601, USA', Notes: 'Met at the fair\nLikes tea\nBirthday: 06-02 (no year)\nWebsite: https://maya.example' });
    expect(row(t, 1)).toEqual({ 'First name': 'Jürgen', 'Last name': 'Müller', Phone: '312 555 0103' });
    expect(row(t, 2)).toEqual({ 'Full name': 'Cher', Phone: '+13125550104', Birthday: '1990-02-01' });
    expect(row(t, 3)).toEqual({ Company: 'Lane Ltd', 'Company phone': '312 555 0199', Website: 'https://lane.example', About: 'Email: hello@lane.example' });
  });

  test('a company saves as a company', () => {
    const t = parseVcf(toVcf([{ company: true, first: '', last: '', name: 'Lane Ltd', cells: [cell('domain', 'lane.example'), cell('phone', '312 555 0199')] }]));
    expect(row(t)).toEqual({ Company: 'Lane Ltd', 'Company phone': '312 555 0199', Website: 'lane.example' });
  });
});

describe('CSV files', () => {
  test('what is saved reads back the same', () => {
    const columns = ['First name', 'Phone', 'Note'], rows = [['Zoë', '+1 312 555 0177', 'said "no", then\nyes'], ['Bo', '-5', 'a;b']];
    expect(parseCsv(toCsv(columns, rows))).toEqual({ columns, rows });
  });

  test('a cell cannot run as a formula', () => {
    expect(parseCsv(toCsv(['A'], [['=1+1'], ['@x'], ['+cmd|x']])).rows).toEqual([["'=1+1"], ["'@x"], ["'+cmd|x"]]);
  });
});

describe('cards go into the CRM', () => {
  let crm: Awaited<ReturnType<typeof freshCrm>>;
  beforeEach(async () => { crm = await freshCrm(); }, 60_000);

  test('headings match by themselves, and the same file twice adds nothing', async () => {
    const t = parseVcf([toVcf([nora]).trim(), card(['FN:Lane Ltd', 'ORG:Lane Ltd', 'X-ABSHOWAS:COMPANY', 'TEL:312 555 0199', 'NOTE:Bakery']), card(['FN:Cher', 'TEL:312 555 0104'])].join('\r\n'));
    const map = await crm.read('import_map', { columns: t.columns });
    expect(map).not.toContain(null);
    const run = async () => (await crm.write([{ op: 'import', name: 'Cards', columns: t.columns, rows: t.rows }])).results[0];
    expect(await run()).toMatchObject({ contacts_created: 2, companies_created: 2, error_count: 0 });
    const found = (await crm.read('list', { object: 'contact', q: 'nora' })).rows[0];
    expect(found).toMatchObject({ first_name: 'Nora', email: 'nora@vance.example', more_emails: ['n@home.example', 'nv@work.example'], birthday: '1985-04-12', links_: { company: { title: 'Vance Tools, Inc.' } } });
    expect((await crm.read('list', { object: 'company', q: 'lane' })).rows[0]).toMatchObject({ phone: '312 555 0199', description: 'Bakery' });
    expect(await run()).toMatchObject({ records_created: 0 });
  });
});
