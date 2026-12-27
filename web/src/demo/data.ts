// Made-up people and companies. Phone numbers are from the 555-01xx range kept for fiction.
type Op = Record<string, unknown>;
const day = (n: number, h = 10) => { const d = new Date(); d.setDate(d.getDate() + n); d.setHours(h, 0, 0, 0); return d.toISOString(); };
const date = (n: number) => day(n).slice(0, 10);

export const structure: Op[] = [
  { op: 'create_field', object: 'company', label: 'Units serviced', type: 'number' },
  { op: 'create_field', object: 'contact', label: 'Preferred channel', type: 'enum', options: ['Call', 'Text', 'Email'] },
  { op: 'create_field', object: 'contact', label: 'How we met', type: 'text' },
  { op: 'create_pipeline', name: 'Partnerships', stages: ['Idea', 'Talking', 'Agreed'] },
];

const co = (ref: string, name: string, domain: string, phone: string, industry: string, units?: number): Op =>
  ({ op: 'upsert', object: 'company', ref, values: { name, domain, phone, industry, ...(units ? { units_serviced: units } : {}) } });
const person = (ref: string, first_name: string, last_name: string, v: Op): Op => ({ op: 'create', object: 'contact', ref, values: { first_name, last_name, ...v } });
const link = (a: string, ai: string, b: string, bi: string): Op => ({ op: 'link', a: { object: a, id: `$${ai}` }, b: { object: b, id: `$${bi}` } });

export const records: Op[] = [
  co('harbor', 'Harbor Point Apartments', 'harborpoint.example', '+1 312 555 0110', 'Property management', 140),
  co('lakeside', 'Lakeside Diner', 'lakesidediner.example', '+1 312 555 0122', 'Restaurant', 6),
  co('north', 'Northfield School District', 'northfield.example', '+1 847 555 0135', 'Education', 88),
  co('cedar', 'Cedar & Finch Studio', 'cedarfinch.example', '+1 773 555 0148', 'Design'),
  person('maya', 'Maya', 'Okafor', { email: 'maya@harborpoint.example', phone: '+1 312 555 0111', job_title: 'Property manager', lifecycle_stage: 'customer', preferred_channel: 'Text' }),
  person('luis', 'Luis', 'Brandt', { email: 'luis@lakesidediner.example', phone: '+1 312 555 0123', job_title: 'Owner', lifecycle_stage: 'opportunity', lead_status: 'in_progress' }),
  person('priya', 'Priya', 'Lindqvist', { email: 'priya@northfield.example', phone: '+1 847 555 0136', job_title: 'Facilities director', lifecycle_stage: 'lead', lead_status: 'new' }),
  person('tom', 'Tom', 'Adeyemi', { email: 'tom@cedarfinch.example', job_title: 'Founder', lifecycle_stage: 'lead', how_we_met: 'Trade show in Milwaukee' }),
  person('ana', 'Ana', 'Whitcombe', { phone: '+1 414 555 0159', lifecycle_stage: 'personal', birthday: '1988-03-14' }),
  person('ben', 'Ben', 'Whitcombe', { phone: '+1 414 555 0159', lifecycle_stage: 'personal' }),
  person('sofia', 'Sofia', 'Marek', { email: 'sofia.marek@mail.example', lifecycle_stage: 'subscriber' }),
  link('contact', 'maya', 'company', 'harbor'), link('contact', 'luis', 'company', 'lakeside'),
  link('contact', 'priya', 'company', 'north'), link('contact', 'tom', 'company', 'cedar'),
  { op: 'create', object: 'deal', ref: 'd1', values: { name: 'Boiler replacement', amount: 48000, stage_id: 'Proposal sent', close_date: date(9), deal_type: 'existing_business' } },
  { op: 'create', object: 'deal', ref: 'd2', values: { name: 'Walk-in cooler service plan', amount: 7200, stage_id: 'Meeting booked', close_date: date(-3), deal_type: 'new_business' } },
  { op: 'create', object: 'deal', ref: 'd3', values: { name: 'District maintenance contract', amount: 126000, stage_id: 'Contacted', close_date: date(45), deal_type: 'new_business' } },
  { op: 'create', object: 'deal', ref: 'd4', values: { name: 'Spring tune-up', amount: 3900, stage_id: 'Won', deal_type: 'renewal' } },
  { op: 'create', object: 'deal', ref: 'd5', values: { name: 'Website swap', pipeline_id: 'Partnerships', stage_id: 'Talking' } },
  link('deal', 'd1', 'company', 'harbor'), link('deal', 'd1', 'contact', 'maya'), link('deal', 'd2', 'company', 'lakeside'), link('deal', 'd2', 'contact', 'luis'),
  link('deal', 'd3', 'company', 'north'), link('deal', 'd3', 'contact', 'priya'), link('deal', 'd4', 'company', 'harbor'), link('deal', 'd5', 'company', 'cedar'),
  { op: 'log', kind: 'call', text: 'Maya wants the old boiler out before the cold season. Asked for two options with prices.', outcome: 'reached', minutes: 12, at: day(-4, 14), on: [{ object: 'contact', id: '$maya' }, { object: 'company', id: '$harbor' }, { object: 'deal', id: '$d1' }] },
  { op: 'log', kind: 'note', text: 'Prefers mornings. Gate code is with the front desk.', at: day(-20, 9), on: [{ object: 'contact', id: '$maya' }] },
  { op: 'log', kind: 'meeting', title: 'Kitchen walk-through', text: 'Two compressors are near the end of their life. Luis is comparing one other quote.', at: day(-6, 11), on: [{ object: 'contact', id: '$luis' }, { object: 'deal', id: '$d2' }] },
  { op: 'create', object: 'task', values: { title: 'Send Maya the two boiler options', task_type: 'email', due_at: day(0, 16), priority: 'high', contact_id: '$maya', company_id: '$harbor', deal_id: '$d1' } },
  { op: 'create', object: 'task', values: { title: 'Pick up the borrowed ladder from Ana', due_at: day(-1, 18), contact_id: '$ana' } },
];

// Sent with a bot's key: the first is saved right away, the other two wait for the owner.
export const fromBot: { ops: Op[]; meta: Op }[] = [
  { meta: { asked_by: 'Research helper', reason: 'Priya opened the maintenance contract request and the district board meets next week.', source_ref: 'demo:call:1' }, ops: [
    { op: 'create', object: 'task', values: { title: 'Call Priya about the maintenance contract', task_type: 'call', due_at: day(0, 11), priority: 'high', contact_id: 'PRIYA',
      reasoning: 'The district board meets next Tuesday and usually settles contracts a week ahead.', suggested_script: 'Ask who signs off on the contract.\nOffer the 88-unit survey at no charge.\nAgree on a date for the walk-through.' } } ] },
  { meta: { reason: 'Same phone number and last name. They may be a household, so please look before merging.' }, ops: [{ op: 'merge', object: 'contact', keep: 'ANA', lose: 'BEN' }] },
  { meta: { reason: 'Twelve school districts from the public state directory.', asked_by: 'Research helper' }, ops: ['Alder', 'Birch', 'Cypress', 'Dogwood', 'Elm', 'Fir', 'Ginkgo', 'Hazel', 'Ironwood', 'Juniper', 'Katsura', 'Larch'].map((n, i) => ({
    op: 'upsert', object: 'company', values: { name: `${n} Grove School District`, domain: `${n.toLowerCase()}grove.example`, phone: `+1 847 555 01${60 + i}`, industry: 'Education' } })) },
];

export const flows: Op[] = [
  { op: 'create_workflow', name: 'Welcome a new lead', object: 'contact', trigger: { on: 'added', filter: { and: [{ field: 'lifecycle_stage', op: 'eq', value: 'lead' }] } }, steps: [
    { do: 'if', filter: { and: [{ field: 'phone', op: 'not_empty' }] }, then: [{ do: 'task', title: 'Call {{first_name}} to say hello', task_type: 'call', due_in_days: 1, suggested_script: 'They came in through {{source|an unknown route}}. Ask what they need.' }], else: [{ do: 'task', title: 'Find a number for {{name}}', task_type: 'todo' }] },
    { do: 'wait', days: 7 }, { do: 'task', title: 'Follow up with {{first_name}}', task_type: 'email' }] },
  { op: 'start_workflow', id: 'Welcome a new lead' },
];
export const draft = { op: 'create_workflow', name: 'Check in after 60 quiet days', object: 'contact', trigger: { on: 'matches', filter: { and: [{ field: 'last_activity_at', op: 'older_than_days', value: 60 }] } }, again: true, steps: [{ do: 'task', title: 'Check in with {{first_name}}', task_type: 'call' }] };

export const letters: Op[] = [
  { op: 'create_template', name: 'First hello', subject: 'Good to meet you, {{first_name|there}}', body: 'Hi {{first_name|there}},\n\nThanks for getting in touch. When is a good time for a short call this week?\n\nBest,\nYour name' },
  { op: 'create_template', name: 'Birthday', subject: 'Happy birthday, {{first_name}}!', body: 'Hi {{first_name}},\n\nHappy birthday! I hope you have a great day.\n\nYour name' },
  { op: 'create_email', ref: 'e', subject: 'Winter check for {{company.name|your place}}', body: 'Hi {{first_name}},\n\nBefore the cold weeks start I would like to look over the heating at {{company.name|your place}}. Does next week suit you?\n\nBest,\nYour name', to: ['MAYA', 'LUIS'] },
  { op: 'approve_email', id: '$e' }, { op: 'mark_sent', id: '$e', contact: 'LUIS', skip: true },
];

export const pages: Op[] = [
  { op: 'create_booking_page', name: 'Short call', slug: 'short-call', minutes: 30, hours: [1, 2, 3, 4, 5].map((d) => ({ day: d, from: '09:00', to: '16:00' })), place: 'We call you', intro: 'Pick a time that suits you. We talk about what you need and what it would take.' },
  { op: 'open_booking_page', id: 'short-call' },
];
