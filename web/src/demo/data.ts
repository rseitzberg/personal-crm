// Made-up people and companies. Phone numbers are from the 555-01xx range kept for fiction.
type Op = Record<string, unknown>;
const day = (n: number, h = 10) => { const d = new Date(); d.setDate(d.getDate() + n); d.setHours(h, 0, 0, 0); return d.toISOString(); };
const date = (n: number) => day(n).slice(0, 10);

export const structure: Op[] = [
  { op: 'create_field', object: 'company', label: 'Units serviced', type: 'number' },
  { op: 'create_field', object: 'contact', label: 'Preferred channel', type: 'enum', options: ['Call', 'Text', 'Email'] },
  { op: 'create_field', object: 'contact', label: 'How we met', type: 'text' },
  { op: 'create_pipeline', name: 'Partnerships', sales: false, item: 'Partnership', stages: ['Idea', 'Talking', { name: 'Agreed', kind: 'won' }] },
  { op: 'create_pipeline', name: 'Home projects', sales: false, item: 'Project', stages: ['Idea', 'Getting quotes', 'Under way'] },
];

const co = (ref: string, name: string, domain: string, phone: string, industry: string, units?: number): Op =>
  ({ op: 'upsert', object: 'company', ref, values: { name, domain, phone, industry, ...(units ? { units_serviced: units } : {}) } });
const person = (ref: string, first_name: string, last_name: string, v: Op): Op => ({ op: 'create', object: 'contact', ref, values: { first_name, last_name, ...v } });
const link = (a: string, ai: string, b: string, bi: string): Op => ({ op: 'link', a: { object: a, id: `$${ai}` }, b: { object: b, id: `$${bi}` } });

/** Family and friends. Dates move with today, so Home always has birthdays and people to catch up with. */
const born = (year: number, n: number) => `${year}${date(n).slice(4)}`; // leap years only, so that February 29 works
const talk = (ref: string, kind: string, n: number, text: string): Op => ({ op: 'log', kind, text, at: day(-n, 17), on: [{ object: 'contact', id: `$${ref}` }] });
const message = (id: string, network: string | null, direction: 'in' | 'out', at: string, text: string): Op => ({ op: 'log', kind: network ? 'social' : 'text', ...(network && { network }), direction, text, at, on: [{ object: 'contact', id }] });
export const family: Op[] = [
  { op: 'create', object: 'contact', ref: 'rosa', values: { first_name: 'Rosa', last_name: 'Whitcombe', phone: '+1 414 555 0161', lifecycle_stage: 'personal', birthday: born(1952, 0), keep_in_touch_days: 7 } },
  { op: 'create', object: 'contact', ref: 'dev', values: { first_name: 'Dev', last_name: 'Anand', phone: '+1 312 555 0164', email: 'dev@mail.example', lifecycle_stage: 'personal', birthday: born(1988, 1), keep_in_touch_days: 30 } },
  { op: 'create', object: 'contact', ref: 'grace', values: { first_name: 'Grace', last_name: 'Holloway', phone: '+1 773 555 0166', lifecycle_stage: 'personal', keep_in_touch_days: 90 } },
  { op: 'create', object: 'contact', ref: 'lily', values: { first_name: 'Lily', last_name: 'Whitcombe', lifecycle_stage: 'personal', birthday: born(2016, 9) } },
  { op: 'create', object: 'contact', ref: 'omar', values: { first_name: 'Omar', last_name: 'Haddad', phone: '+1 312 555 0168', lifecycle_stage: 'personal', keep_in_touch_days: 30 } },
  { op: 'update', object: 'contact', id: 'ANA', values: { birthday: born(1984, 4), keep_in_touch_days: 30 } }, { op: 'update', object: 'contact', id: 'BEN', values: { keep_in_touch_days: 14 } },
  { op: 'set_date', contact: 'ANA', what: 'Wedding anniversary', on: born(2012, 6) }, { op: 'set_date', contact: 'BEN', what: 'Wedding anniversary', on: born(2012, 6) },
  { op: 'set_date', contact: '$dev', what: 'First day at the new job', on: date(8), yearly: false }, { op: 'set_date', contact: '$rosa', what: 'Moved into the new house', on: born(2020, 60) },
  { op: 'create', object: 'deal', ref: 'beds', values: { name: 'Raised garden beds', pipeline_id: 'Home projects', stage_id: 'Getting quotes', close_date: date(75) } }, { op: 'link', a: { object: 'deal', id: '$beds' }, b: { object: 'contact', id: '$rosa' } },
  { op: 'create', object: 'deal', ref: 'attic', values: { name: 'Insulate the attic', pipeline_id: 'Home projects', stage_id: 'Under way', close_date: date(20) } }, { op: 'create', object: 'deal', values: { name: 'Repaint the hallway', pipeline_id: 'Home projects', stage_id: 'Idea' } },
  // checked long ago, so that there are details to look at
  { op: 'confirm', object: 'contact', id: '$grace', at: day(-420) },
  talk('rosa', 'call', 12, 'She is planning the garden for spring and wants help with the raised beds.'), talk('dev', 'meeting', 48, 'Dinner downtown. He starts a new job after the holidays.'),
  talk('grace', 'call', 130, 'The lease runs until June. She will send the new terms.'), talk('omar', 'call', 9, 'Talked about the fishing trip.'),
  message('MAYA', null, 'in', day(-1, 9), 'Can you come by at 8 instead of 9 on Thursday?'), message('MAYA', null, 'out', day(-1, 10), 'Yes, 8 works. See you at the side door.'),
  message('$omar', 'WhatsApp', 'in', day(-1, 19), 'Found a cabin by the lake for the fishing trip. Four beds.'), message('$omar', 'WhatsApp', 'out', day(-1, 20), 'Looks great. I will ask Dev about the dates.'),
  message('LUIS', 'Instagram', 'in', day(-2, 12), 'Saw the photos of the diner kitchen you posted. Could we use one on our page?'), message('TOM', 'LinkedIn', 'in', day(-3, 15), 'Good to meet you in Milwaukee. Who does your website?'),
  { op: 'log', kind: 'email', title: 'Survey of the 88 units', text: 'Sent the outline of the survey and two possible dates.', direction: 'out', at: day(-2, 8), on: [{ object: 'contact', id: 'PRIYA' }] },
  { op: 'log', kind: 'call', text: 'Caught up. He is thinking about a second location.', at: day(-20, 17), on: [{ object: 'contact', id: 'BEN' }] },
  ...[['ANA', 'BEN', 'Spouse'], ['BEN', '$rosa', 'Mother'], ['ANA', '$rosa', 'Mother-in-law', 'Daughter-in-law'], ['ANA', '$lily', 'Daughter', 'Mother'], ['BEN', '$lily', 'Daughter', 'Father'], ['$lily', '$rosa', 'Grandmother'],
    ['BEN', '$dev', 'Friend'], ['$dev', '$omar', 'Brother-in-law', 'Brother-in-law'], ['$dev', '$grace', 'Landlord', 'Tenant'], ['MAYA', 'LUIS', 'Neighbor']].map(([contact, other, what, back]) => ({ op: 'relate', contact, other, what, ...(back && { back }) })),
];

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
  { op: 'confirm', object: 'company', id: '$cedar', at: day(-500) },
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
  // two calls with no time: the queue
  { op: 'create', object: 'task', values: { title: 'Call Luis about the other quote', task_type: 'call', contact_id: '$luis', company_id: '$lakeside', watch_words: ['price', 'other quote'], cues: 'price, expensive: Offer to split the work into two visits.', questions: 'When do you decide?' } },
  { op: 'create', object: 'task', values: { title: 'Call Maya to confirm Thursday', task_type: 'call', priority: 'low', contact_id: '$maya', company_id: '$harbor' } },
];

// Sent with a bot's key: the first is saved right away, the other two wait for the owner.
export const fromBot: { ops: Op[]; meta: Op }[] = [
  { meta: { asked_by: 'Research helper', reason: 'Priya opened the maintenance contract request and the district board meets next week.', source_ref: 'demo:call:1' }, ops: [
    { op: 'create', object: 'task', values: { title: 'Call Priya about the maintenance contract', task_type: 'call', due_at: day(0, 11), priority: 'high', contact_id: 'PRIYA',
      reasoning: 'The district board meets next Tuesday and usually settles contracts a week ahead.', suggested_script: 'Ask who signs off on the contract.\nOffer the 88-unit survey at no charge.\nAgree on a date for the walk-through.',
      watch_words: ['budget', 'board meeting', 'another vendor'], watch_notes: 'Who decides, and by when.', questions: 'Who signs off on the contract?\nWhen does the board vote?\nIs anyone else quoting?',
      cues: 'price, cost, expensive: The 88-unit survey is free, and the price is fixed for a year.\nanother vendor, other quote: Ask what they liked about it before comparing.' } } ] },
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
