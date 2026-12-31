import { type Page, expect, test } from '@playwright/test';
import { limitBrowser } from '../limited-browser.mjs';

let errors: string[];
test.beforeEach(async ({ page }) => {
  errors = []; page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.addInitScript(limitBrowser);
  await page.goto('/'); expect(await page.evaluate(() => [typeof WebAssembly, typeof indexedDB, typeof FileReader, 'locks' in navigator])).toEqual(['undefined', 'undefined', 'undefined', false]); await expect(page.getByRole('heading', { name: 'Open deals' })).toBeVisible({ timeout: 45_000 });
});
test.afterEach(() => expect(errors).toEqual([]));
const go = (page: Page, h: string) => page.evaluate((x) => { location.hash = x; }, h);
const toast = (page: Page, t: string) => expect(page.locator('.toasts')).toContainText(t);
const openContact = async (page: Page, name: string) => { await go(page, '/contacts'); await page.getByRole('link', { name, exact: true }).click(); await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible(); };

test('no screen is wider than the window', async ({ page }) => {
  for (const h of ['/', '/contacts', '/companies', '/deals', '/deals?as=table', '/tasks', '/calls', '/review', '/check', '/segments', '/emails', '/emails/templates', '/meetings', '/meetings/pages', '/book/short-call', '/workflows', '/import', '/more', '/settings/fields', '/settings/pipelines', '/settings/bots', '/settings/general']) {
    await go(page, h); await expect(page.locator('main h1')).toBeVisible(); await page.waitForTimeout(150);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), h).toBeLessThanOrEqual(0);
  }
});

test('add a contact, edit it, note a call, and undo', async ({ page }) => {
  await go(page, '/contacts'); await page.getByRole('button', { name: 'New contact' }).click();
  await page.getByLabel('First name').fill('Nora'); await page.getByLabel('Last name').fill('Vance'); await page.getByLabel('Phone').fill('312 555 0177');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Nora Vance' })).toBeVisible();
  await page.getByRole('button', { name: 'Edit email' }).click(); await page.getByLabel('Email', { exact: true }).fill('nora@vance.example'); await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('.props')).toContainText('nora@vance.example');
  await page.getByRole('button', { name: 'Log call' }).click(); await page.getByLabel('What happened').fill('Wants a quote'); await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.timeline')).toContainText('Wants a quote');
  await page.locator('.toast', { hasText: 'Added to the timeline' }).getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.timeline')).not.toContainText('Wants a quote');
});

test('link a company, make a new one from the card, and unlink', async ({ page }) => {
  await openContact(page, 'Sofia Marek');
  const box = page.locator('.right section', { hasText: 'Companies' }).first();
  await box.getByRole('button', { name: 'Add' }).click(); await box.getByRole('searchbox').fill('Lakeside'); await box.getByRole('button', { name: /Lakeside Diner/ }).click();
  await expect(box.getByRole('link', { name: 'Lakeside Diner' })).toBeVisible(); await expect(box).toContainText('Primary');
  await box.getByRole('button', { name: 'Add' }).click(); await box.getByRole('searchbox').fill('Marek Books'); await box.getByRole('button', { name: /as a new company/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).click();
  await expect(box.getByRole('link', { name: 'Marek Books' })).toBeVisible();
  await box.getByRole('button', { name: 'Unlink Lakeside Diner' }).click();
  await expect(box.getByRole('link', { name: 'Lakeside Diner' })).toBeHidden();
});

test('search, sort, filter with a group, save and pin a view, edit in the table', async ({ page, isMobile }) => {
  await go(page, '/contacts'); const rows = page.locator('.grid tbody tr');
  await page.getByLabel('Search contacts').fill('whitcombe'); await expect(rows).toHaveCount(4); await page.getByLabel('Search contacts').fill(''); await expect(rows).toHaveCount(13);
  await page.getByRole('button', { name: 'Name' }).click(); await page.getByRole('button', { name: /^Name/ }).click(); await expect(rows.first()).toContainText('Tom');
  await page.getByRole('button', { name: 'Filter' }).click(); await page.getByRole('button', { name: 'Add rule' }).click();
  await page.getByLabel('Field').selectOption('lifecycle_stage'); await page.locator('.rule select').nth(2).selectOption('lead'); await expect(rows).toHaveCount(3);
  await page.getByLabel('Match').selectOption('any'); await page.getByRole('button', { name: 'Add group' }).click();
  await page.locator('.filter.inner').getByLabel('Field').selectOption('linked:company'); await page.locator('.filter.inner').getByRole('searchbox').fill('Lakeside'); await page.locator('.filter.inner').getByRole('button', { name: /Lakeside/ }).click();
  await expect(rows).toHaveCount(4);
  await page.getByRole('button', { name: 'Save view' }).click(); await page.getByLabel('Name', { exact: true }).fill('My leads'); await page.getByLabel('Pin it to the menu').check(); await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('button', { name: 'My leads' })).toHaveAttribute('aria-pressed', 'true'); await expect(rows).toHaveCount(4);
  if (!isMobile) await expect(page.locator('.pins')).toContainText('My leads');
  const cell = page.locator('tr', { hasText: 'Tom Adeyemi' }).locator('td.can', { hasText: 'Founder' });
  await cell.focus(); await cell.press('Enter'); await page.locator('.editing input').fill('Owner'); await page.locator('.editing input').press('Enter');
  await expect(page.locator('tr', { hasText: 'Tom Adeyemi' })).toContainText('Owner');
});

test('move a deal by the menu and by dragging', async ({ page, isMobile }) => {
  await go(page, '/deals'); const stage = (n: string) => page.getByRole('region', { name: n, exact: true });
  await page.getByLabel('Move Boiler replacement').selectOption({ label: 'Won' }); await expect(stage('Won')).toContainText('Boiler replacement');
  if (isMobile) return;
  await stage('Contacted').locator('li').dragTo(stage('Meeting booked')); await expect(stage('Meeting booked')).toContainText('District maintenance contract');
});

test('a bot\'s task shows why and what to say, and finishing it reaches the timeline', async ({ page }) => {
  await go(page, '/tasks'); await page.getByRole('link', { name: 'Call Priya about the maintenance contract' }).click();
  const d = page.getByRole('dialog'); await expect(d).toContainText('settles contracts a week ahead'); await expect(d).toContainText('88-unit survey');
  await d.getByLabel('How did it go?').selectOption('voicemail'); await d.getByLabel('Notes').fill('Left a message'); await d.getByRole('button', { name: 'Finish task' }).click();
  await toast(page, 'Task done'); await openContact(page, 'Priya Lindqvist'); await expect(page.locator('.timeline')).toContainText('Left a message');
  await go(page, '/tasks'); await page.getByLabel('Finish: Pick up the borrowed ladder from Ana').click(); await expect(page.locator('.tasks > li')).toHaveCount(4);
});

test('review: edit then approve, reject with a note, undo', async ({ page }) => {
  await go(page, '/review'); const merge = page.locator('.change', { hasText: 'household' }), batch = page.locator('.change', { hasText: 'Twelve school' });
  await expect(merge).toContainText('Merge away contact Ben Whitcombe'); await merge.getByLabel('Note to the bot').fill('They are two people'); await merge.getByRole('button', { name: 'Reject' }).click(); await expect(merge).toBeHidden();
  await batch.getByRole('button', { name: 'Edit first' }).click(); const d = page.getByRole('dialog');
  await d.getByLabel('name').first().fill('Alder Valley School District'); await d.getByRole('button', { name: 'Leave this step out' }).last().click(); await d.getByRole('button', { name: 'Approve these' }).click();
  await toast(page, 'Approved and saved'); await go(page, '/companies'); await expect(page.locator('.grid tbody tr')).toHaveCount(15); await expect(page.locator('.grid')).toContainText('Alder Valley');
  await go(page, '/review'); await page.getByRole('button', { name: 'From bots' }).click(); await expect(page.locator('.change', { hasText: 'two people' })).toContainText('rejected');
  await batch.getByRole('button', { name: 'Undo' }).click(); await expect(batch).toContainText('undone'); await go(page, '/companies'); await expect(page.locator('.grid tbody tr')).toHaveCount(4);
});

test('settings: a new field, a new stage, a bot key shown once', async ({ page }) => {
  await go(page, '/settings/fields'); await page.getByRole('button', { name: 'New field' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Shirt size'); await page.getByLabel('Kind').selectOption('enum'); await page.getByLabel('Options, one per line').fill('Small\nLarge'); await page.getByRole('button', { name: 'Save' }).click();
  await openContact(page, 'Tom Adeyemi'); await page.getByRole('button', { name: 'Show empty fields' }).click(); await page.getByRole('button', { name: 'Edit shirt size' }).click(); await page.getByLabel('Shirt size').selectOption({ label: 'Large' }); await page.locator('.prop').getByRole('button', { name: 'Save' }).click(); await expect(page.locator('.props')).toContainText('Large');
  await go(page, '/settings/pipelines'); await page.getByLabel('New stage in Sales').fill('Site visit'); await page.locator('.box').first().getByRole('button', { name: 'Add stage' }).click(); await go(page, '/deals'); await expect(page.getByRole('region', { name: 'Site visit' })).toBeAttached();
  await go(page, '/settings/bots'); await page.getByLabel('Name of the bot').fill('Helper'); await page.getByRole('button', { name: 'Make a key' }).click(); await expect(page.locator('.key')).toHaveText(/^crm_.{20,}/); await page.getByRole('button', { name: 'Done' }).click(); await expect(page.locator('.key')).toBeHidden(); await expect(page.locator('.order')).toContainText('Helper');
});

test('search everything', async ({ page }) => {
  await page.getByLabel('Search everything').fill('brandt'); await page.locator('.top').getByRole('link', { name: /Luis Brandt/ }).click(); await expect(page.getByRole('heading', { name: 'Luis Brandt' })).toBeVisible();
});

const csv = (name: string, text: string) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(text) });
test('import a file: match, check first, save as a segment, undo', async ({ page }) => {
  await go(page, '/import');
  await page.getByLabel('Choose a CSV or contact card file').setInputFiles(csv('people.xlsx', 'x')); await expect(page.getByRole('alert')).toContainText('choose Download or Save as');
  await page.getByLabel('Choose a CSV or contact card file').setInputFiles(csv('Trade show.csv', 'Name,Email,Company,Badge,Birthday\r\n"Vance, Nora",nora@vance.example,Vance Tools,A1,soon\r\nMaya Okafor,maya@harborpoint.example,,B2,\r\n'));
  await expect(page.getByLabel('Email goes to')).toHaveValue('contact.email'); await expect(page.getByLabel('Badge goes to')).toHaveValue('');
  await page.getByLabel('Badge goes to').selectOption({ label: 'Add “Badge” to contacts' }); await expect(page.getByLabel('Badge goes to')).toHaveValue('contact.badge');
  await page.getByLabel('Also save them as a segment').check(); await page.getByRole('button', { name: 'Check first' }).click();
  const will = page.getByRole('status').filter({ hasText: 'What will happen' });
  await expect(will).toContainText('1 new contacts'); await expect(will).toContainText('1 new companies'); await expect(will).toContainText('1 updated'); await will.getByText('1 problem').click(); await expect(will).toContainText('Row 2, Birthday: “soon”');
  await page.getByRole('button', { name: 'Import', exact: true }).click(); await expect(page.getByRole('heading', { name: 'Trade show is in' })).toBeVisible();
  await page.getByRole('link', { name: 'Open the segment' }).click(); await expect(page.getByRole('heading', { name: 'Trade show', level: 1 })).toBeVisible(); await expect(page.locator('tbody tr')).toHaveCount(2);
  await go(page, '/import'); await page.getByRole('button', { name: 'Undo this import' }).click(); await toast(page, 'Import undone'); await expect(page.getByText('undone', { exact: true })).toBeVisible();
  await go(page, '/contacts'); await page.getByRole('searchbox').last().fill('nora'); await expect(page.locator('tbody tr')).toHaveCount(0);
});

test('save a filtered list to a file, and import contact cards', async ({ page }) => {
  await go(page, '/contacts'); await page.getByLabel('Search contacts').fill('whitcombe'); await expect(page.locator('.grid tbody tr')).toHaveCount(4);
  const saved = async (button: RegExp) => {
    await page.getByRole('button', { name: 'Save to file' }).click(); await expect(page.getByRole('dialog')).toContainText('All 4 contacts in this list');
    const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: button }).click()]);
    const chunks: Buffer[] = []; for await (const c of await file.createReadStream()) chunks.push(c as Buffer);
    return { name: file.suggestedFilename(), text: Buffer.concat(chunks).toString('utf8') };
  };
  const table = await saved(/^CSV/); expect(table.name).toBe('Contacts.csv');
  expect(table.text).toContain('First name,Last name,Email,Phone,Company,Job title'); expect(table.text.trim().split('\r\n')).toHaveLength(5);
  const cards = await saved(/^Contact cards/); expect(cards.name).toBe('Contacts.vcf');
  expect(cards.text.match(/BEGIN:VCARD/g)).toHaveLength(4); expect(cards.text).toContain('Whitcombe');
  // ticked rows only, even after the search has moved on
  await page.locator('.grid tbody input[type=checkbox]').first().check(); await page.getByLabel('Search contacts').fill('');
  await page.getByRole('button', { name: 'Save to file' }).click(); await expect(page.getByRole('dialog')).toContainText('The 1 you ticked');
  const [one] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /^Contact cards/ }).click()]);
  expect(one.suggestedFilename()).toBe('Contacts.vcf');

  await go(page, '/import');
  const vcf = ['BEGIN:VCARD', 'VERSION:3.0', 'N:Vance;Nora;;;', 'FN:Nora Vance', 'TEL;TYPE=CELL:312 555 0177', 'EMAIL:nora@vance.example', 'ORG:Vance Tools', 'END:VCARD'].join('\r\n');
  await page.getByLabel('Choose a CSV or contact card file').setInputFiles({ name: 'Nora.vcf', mimeType: 'text/vcard', buffer: Buffer.from(vcf) });
  await expect(page.getByText('1 card in Nora.')).toBeVisible(); await expect(page.getByLabel('Phone goes to')).toHaveValue('contact.phone');
  await page.getByRole('button', { name: 'Check first' }).click(); await expect(page.locator('.totals')).toContainText('1 new contacts');
  await page.getByRole('button', { name: 'Import', exact: true }).click(); await expect(page.getByRole('heading', { name: 'Nora is in' })).toBeVisible();
  await page.getByRole('button', { name: 'Undo this import' }).click(); await toast(page, 'Import undone');
  await go(page, '/contacts'); await page.getByLabel('Search contacts').fill('vance'); await expect(page.getByText('Nothing matches.')).toBeVisible();
});

test('segments: one that updates itself and one filled by hand', async ({ page }) => {
  await go(page, '/segments'); await page.getByRole('button', { name: 'New segment' }).click();
  const box = page.getByRole('dialog'); await box.getByLabel('Name').fill('Leads'); await box.getByRole('button', { name: 'Add rule' }).click();
  await box.getByLabel('Field').selectOption('lifecycle_stage'); await box.locator('.rule select').last().selectOption('lead'); await expect(box.getByRole('status')).toContainText('3 matches now');
  await box.getByRole('button', { name: 'Save' }).click(); await expect(page.locator('main')).toContainText('3 contacts, updates itself');
  await page.getByRole('link', { name: 'Leads' }).click(); await expect(page.locator('tbody tr')).toHaveCount(3);
  await go(page, '/contacts'); await page.getByRole('checkbox').nth(1).check(); await page.getByLabel('Add to segment').selectOption('new');
  await page.getByRole('dialog').getByLabel('Name').fill('Holiday cards'); await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click(); await toast(page, 'Segment made');
  await go(page, '/segments'); await expect(page.locator('main')).toContainText('1 contact, fixed list');
  await page.getByRole('button', { name: 'Archive Holiday cards' }).click(); await toast(page, 'Segment archived'); await expect(page.locator('main')).not.toContainText('Holiday cards');
});

test('home shows what bots saved: undo, send back, and a stopped bot', async ({ page }) => {
  const news = page.locator('.news'), item = news.locator('.change', { hasText: 'Call Priya' });
  await expect(news.getByRole('alert')).toContainText('Inbox helper was stopped. It sent exactly the same change 3 times'); await expect(news).toContainText('4 new');
  await news.getByRole('link', { name: 'See the last one' }).click(); await expect(page).toHaveURL(/#\/review\/./); await expect(news).toHaveCount(0); await expect(page.locator('.change')).toContainText('repeats itself'); await page.getByRole('button', { name: 'Reject' }).click();
  await go(page, '/'); await item.getByRole('button', { name: 'Send back' }).click(); await page.getByLabel('What should be different?').fill('Call her after lunch'); await page.getByRole('dialog').getByRole('button', { name: 'Send back' }).click();
  await toast(page, 'Scout reads it the next time'); await expect(item).toHaveCount(0);
  await news.locator('.change').first().getByRole('button', { name: 'Undo' }).click(); await expect(news).toContainText('2 new');
  await news.getByRole('button', { name: 'All good' }).click(); await news.getByRole('button', { name: 'Let it go on' }).click(); await expect(news).toHaveCount(0);
  await go(page, '/review'); await page.getByRole('button', { name: 'From bots' }).click(); await expect(page.locator('main')).toContainText('You sent back: Call her after lunch');
});

test('workflows: what ran, make one with a branch, start it, see it work', async ({ page }) => {
  await go(page, '/workflows'); await page.getByRole('link', { name: 'Welcome a new lead' }).click(); await expect(page.locator('main')).toContainText('Nadia Ferro'); await expect(page.locator('main')).toContainText('Waits until');
  await go(page, '/workflows'); await page.getByRole('button', { name: 'New workflow' }).click(); const d = page.getByRole('dialog');
  await d.getByLabel('Name', { exact: true }).fill('Won work'); await d.getByLabel('It is about').selectOption('deal'); await d.getByLabel('It starts when').selectOption('changed'); await d.getByLabel('Field that changes').selectOption('stage_id');
  await d.getByRole('button', { name: 'Add rule' }).click(); await d.getByLabel('Field', { exact: true }).selectOption('stage_id'); await d.getByLabel('Stage', { exact: true }).selectOption({ label: 'Won' });
  await d.getByLabel('Add a step').selectOption('if'); const branch = d.locator('fieldset').first(); await branch.getByRole('button', { name: 'Add rule' }).click(); await branch.getByLabel('Field', { exact: true }).selectOption('amount'); await branch.getByLabel('Comparison').selectOption('gt'); await branch.getByLabel('Amount').fill('1000');
  await branch.getByLabel('Add a step').first().selectOption('task'); await branch.getByLabel('Title').fill('Thank {{contact.first_nam}}');
  await d.getByRole('button', { name: 'Save' }).click(); await expect(d.getByRole('alert')).toContainText('no field "first_nam"');
  await branch.getByLabel('Title').fill('Thank {{contact.first_name}} for {{name}}'); expect(await d.evaluate((x) => x.scrollWidth - x.clientWidth)).toBeLessThanOrEqual(0); await d.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: /Won work/ })).toBeVisible(); await page.getByRole('button', { name: 'Start' }).click(); await expect(d).toContainText('1 deal matches right now, such as Spring tune-up'); await d.getByRole('button', { name: 'Start' }).click(); await toast(page, 'Started');
  await go(page, '/deals'); await page.getByLabel('Move Walk-in cooler service plan').selectOption({ label: 'Won' }); await toast(page, 'Moved to Won');
  await go(page, '/tasks'); await expect(page.locator('main')).toContainText('Thank Luis for Walk-in cooler service plan');
  await go(page, '/workflows'); await page.getByRole('link', { name: 'Won work' }).click(); await page.getByRole('button', { name: 'Edit' }).click(); await d.getByLabel('Name', { exact: true }).fill('Won jobs'); await d.getByRole('button', { name: 'Save' }).click(); await toast(page, 'Workflow saved');
  await expect(page.getByRole('heading', { name: /Won jobs/ })).toContainText('On'); await page.getByRole('button', { name: 'Pause' }).click(); await expect(page.getByRole('heading', { name: /Won jobs/ })).toContainText('Paused');
});

test('things can be called something else', async ({ page }) => {
  await go(page, '/settings/general'); await page.getByLabel('deal, one of them').fill('Opportunity'); await page.getByLabel('deal, more than one').fill('Opportunities'); await page.getByRole('button', { name: 'Save names' }).click(); await toast(page, 'Saved');
  await go(page, '/deals'); await expect(page.getByRole('heading', { name: 'Opportunities', level: 1 })).toBeVisible(); await page.getByRole('button', { name: 'New opportunity' }).click(); await expect(page.getByRole('dialog')).toContainText('New opportunity'); await page.keyboard.press('Escape');
  await go(page, '/settings/general'); await page.getByRole('button', { name: 'Use the plain names' }).click(); await go(page, '/deals'); await expect(page.getByRole('heading', { name: 'Deals', level: 1 })).toBeVisible();
});

test('meetings: plan one, make a booking page, open it, and book as a visitor', async ({ page }) => {
  await go(page, '/contacts'); await page.getByRole('link', { name: 'Priya Lindqvist' }).first().click(); await page.getByRole('button', { name: 'Plan meeting' }).click(); const d = page.getByRole('dialog');
  await expect(d.getByLabel('Title')).toHaveValue('Meeting with Priya Lindqvist'); await expect(d.getByLabel(/^Minutes/)).toHaveValue('30'); await d.getByLabel(/^Due/).fill('2099-03-02T10:00'); await d.getByLabel(/^Place/).fill('Town hall'); await d.getByRole('button', { name: 'Add', exact: true }).click();
  await go(page, '/meetings'); const row = page.getByRole('listitem').filter({ hasText: 'Meeting with Priya Lindqvist' }); await expect(row).toContainText('30 minutes · Town hall'); await row.getByRole('link', { name: 'Meeting with Priya Lindqvist' }).or(row.getByRole('button', { name: 'Meeting with Priya Lindqvist' })).first().click();
  await expect(d.getByRole('link', { name: 'Add to Google Calendar' })).toHaveAttribute('href', /action=TEMPLATE&text=Meeting\+with\+Priya\+Lindqvist&dates=20990302T\d{6}Z%2F20990302T\d{6}Z&location=Town\+hall/); await d.getByRole('button', { name: 'Close' }).click();
  await go(page, '/meetings'); await page.getByRole('link', { name: 'Booking pages' }).click(); await page.getByRole('button', { name: 'New booking page' }).click(); await d.getByLabel('Name', { exact: true }).fill('Roof check'); await expect(d.getByLabel('Address ends in')).toHaveValue('roof-check');
  await d.getByLabel(/^Place/).fill('At your place'); expect(await d.evaluate((x) => x.scrollWidth - x.clientWidth)).toBeLessThanOrEqual(0); await d.getByRole('button', { name: 'Save' }).click(); const card = page.locator('.change').filter({ hasText: 'Roof check' });
  await expect(card).toContainText('Closed'); await card.getByRole('button', { name: 'Open to the public' }).click(); await expect(card.getByRole('button', { name: 'Close' })).toBeVisible();
  await card.getByRole('link').click(); await expect(page.getByRole('heading', { name: 'Roof check' })).toBeVisible(); await expect(page.getByRole('navigation', { name: 'Main' })).toBeHidden();
  await page.locator('.times button').first().click(); await page.getByLabel('Your name').fill('Omar Reyes'); await page.getByLabel('Email').fill('omar@reyes.example'); await page.getByRole('button', { name: 'Book it' }).click();
  await expect(page.getByRole('heading', { name: "You're booked" })).toBeVisible(); await expect(page.locator('main')).toContainText('At your place');
  await page.getByRole('link', { name: 'Back to the CRM' }).click(); await expect(card).toContainText('1 booked'); await go(page, '/meetings'); await expect(page.locator('main')).toContainText('Roof check with Omar Reyes'); await openContact(page, 'Omar Reyes');
});

test('people: related to each other, and who to keep in touch with', async ({ page }) => {
  const touch = page.locator('section', { has: page.getByRole('heading', { name: 'Dates and keeping in touch' }) }); await expect(touch).toContainText('Rosa WhitcombeBirthday today, turns'); await expect(touch).toContainText('Dev AnandBirthday tomorrow');
  await expect(page.locator('h1 + section')).toContainText('Dates and keeping in touch'); await expect(page.locator('h1 + section + .notice')).toContainText('waiting for you');
  expect((await touch.boundingBox())!.y).toBeLessThan(400); await touch.getByRole('button', { name: /^Show/ }).click(); await expect(touch).toContainText('planned every 14 days'); await expect(touch).not.toContainText('Omar Haddad');
  await openContact(page, 'Sofia Marek'); const box = page.locator('.right section', { hasText: 'Related people' }); await box.getByRole('button', { name: 'Add' }).click(); await box.getByRole('searchbox').fill('priya'); await box.getByRole('button', { name: /Priya Lindqvist/ }).click();
  await box.getByLabel("Priya Lindqvist is Sofia Marek's").fill('Mother'); await box.getByRole('button', { name: 'Save' }).click(); await expect(box.locator('.cards')).toContainText('Mother');
  await box.getByRole('link', { name: 'Priya Lindqvist' }).click(); await expect(page.getByRole('heading', { name: 'Priya Lindqvist', level: 1 })).toBeVisible(); await expect(box.locator('.cards')).toContainText('Child'); await box.getByRole('button', { name: 'Remove relation with Sofia Marek' }).click(); await expect(box).toContainText('None yet');
});

test('activity: everything with everyone, by kind and by person, and logging a message', async ({ page }) => {
  await page.getByRole('link', { name: 'See all', exact: true }).click(); await expect(page.getByRole('heading', { name: 'Activity', level: 1 })).toBeVisible();
  const list = page.locator('main'), tab = (name: string) => page.getByRole('group', { name: 'Show' }).getByRole('button', { name, exact: true });
  await expect(list).toContainText('WhatsApp message from Omar Haddad'); await expect(list).toContainText('Text message to Maya Okafor'); await expect(list).toContainText('Call with Rosa Whitcombe'); await expect(page.getByRole('heading', { name: 'Yesterday' })).toBeVisible();
  await expect(list).not.toContainText('was added'); await page.getByLabel('Also show new tasks').click(); await expect(list).toContainText('was added'); await page.getByRole('button', { name: 'Show older' }).click(); await expect(list.locator('.entry').nth(60)).toBeAttached();
  await tab('Texts').click(); await expect(list).toContainText('Can you come by at 8'); await expect(list).not.toContainText('WhatsApp'); await tab('Social media').click(); await expect(list).toContainText('Instagram message from Luis Brandt'); await expect(list).not.toContainText('Can you come by at 8');
  await tab('All').click(); await page.getByLabel('Find a contact').fill('Omar'); await page.getByRole('button', { name: /^Omar Haddad/ }).click(); await expect(list).toContainText('fishing trip'); await expect(list).not.toContainText('Maya');
  await list.getByRole('link', { name: 'Omar Haddad' }).first().click(); await expect(page.getByRole('heading', { name: 'Omar Haddad', level: 1 })).toBeVisible(); await page.goBack(); await expect(page.locator('.picked')).toContainText('Omar Haddad'); await page.getByRole('button', { name: 'Clear contact' }).click(); await expect(list).toContainText('Maya Okafor');
  await page.getByRole('button', { name: 'Log something' }).click(); const d = page.getByRole('dialog'); await d.getByLabel('What was it?').selectOption('message'); await d.getByLabel('Where').selectOption('Signal'); await d.getByLabel('What it said').fill('See you at noon');
  await d.getByRole('button', { name: 'Save' }).click(); await expect(d.getByRole('alert')).toHaveText('Pick the person first.');
  await d.getByLabel('Find a contact').fill('Grace'); await d.getByRole('button', { name: /^Grace/ }).click(); await d.getByRole('button', { name: 'Save' }).click(); await toast(page, 'Added to the timeline'); await expect(list).toContainText('Signal message from Grace Holloway');
  await openContact(page, 'Grace Holloway'); await expect(page.locator('.timeline')).toContainText('Signal message from them');
  await page.getByRole('button', { name: 'Log message' }).click(); await d.getByLabel('Who wrote it?').selectOption('out'); await d.getByLabel('What it said').fill('On my way'); await d.getByRole('button', { name: 'Save' }).click(); await expect(page.locator('.timeline')).toContainText('Text message from you');
});

test('dates that matter: on Home and on a contact; and a pipeline that is not sales', async ({ page }) => {
  const touch = page.locator('section', { has: page.getByRole('heading', { name: 'Dates and keeping in touch' }) }); await expect(touch).toContainText('Wedding anniversary in 6 days');
  await openContact(page, 'Sofia Marek'); const box = page.locator('.right section', { hasText: 'Dates that matter' }); await box.getByRole('button', { name: 'Add' }).click(); await box.getByLabel('What is it?').fill('Name day'); await box.getByLabel('Date', { exact: true }).fill('2001-05-15'); await box.getByRole('button', { name: 'Save' }).click();
  await expect(box.locator('.cards')).toContainText('Name dayMay 15, 2001, every year'); await expect(page.locator('.mid')).toContainText('Name day'); await box.getByRole('button', { name: 'Remove Name day' }).click(); await expect(box).toContainText('None yet');
  await go(page, '/deals'); await page.getByLabel('Pipeline').selectOption({ label: 'Home projects' }); await expect(page.getByRole('heading', { name: 'Home projects', level: 1 })).toBeVisible(); await expect(page.locator('.board')).toContainText('Raised garden beds'); await expect(page.locator('.board')).toContainText('Dropped'); await expect(page.locator('.board')).not.toContainText('$');
  await page.getByRole('button', { name: 'New project' }).click(); const d = page.getByRole('dialog'); await expect(d.getByLabel('Amount')).toHaveCount(0); await d.getByLabel('Name', { exact: true }).fill('Fix the gate'); await d.getByLabel('Target date').fill('2030-01-02'); await d.getByRole('button', { name: 'Add', exact: true }).click(); await toast(page, 'Project added');
  await page.getByRole('link', { name: 'Fix the gate' }).click(); await expect(page.locator('.sub')).toHaveText('Home projects · Idea'); await expect(page.locator('.props')).toContainText('Target date'); await expect(page.locator('.props')).not.toContainText('Status');
  await go(page, '/settings/pipelines'); await page.getByLabel('Name of the new pipeline').fill('Trips'); await page.locator('form', { has: page.getByLabel('Name of the new pipeline') }).getByLabel('For sales').uncheck(); await page.getByRole('button', { name: 'Add pipeline' }).click(); await toast(page, 'Pipeline added');
  await expect(page.getByLabel('What one thing in Trips is called')).toBeVisible(); await expect(page.locator('.box', { has: page.getByLabel('What one thing in Trips is called') })).toContainText('Ends well');
});

test('emails: from a template, preview, approve, mark as sent', async ({ page }) => {
  await go(page, '/emails/templates'); await page.getByRole('button', { name: 'New template' }).click(); const d = page.getByRole('dialog');
  await d.getByLabel('Name', { exact: true }).fill('Price list'); await d.getByLabel('Subject', { exact: true }).fill('Prices for '); await d.getByLabel('Add a field to the subject').selectOption('company.name'); await expect(d.getByLabel('Subject', { exact: true })).toHaveValue('Prices for {{company.name}}');
  await d.getByLabel('Text', { exact: true }).fill('Hi {{first_name}}, here they are.'); await d.getByRole('button', { name: 'Save' }).click(); await toast(page, 'Template saved');
  await go(page, '/contacts'); await page.getByRole('link', { name: 'Priya Lindqvist' }).first().click(); await page.getByRole('button', { name: 'Write email' }).click();
  await d.getByLabel('Start from a template').selectOption({ label: 'Price list' }); await d.getByLabel('Find a contact').fill('ana'); await d.getByRole('button', { name: /Ana Whitcombe/ }).click();
  await expect(d.getByRole('status')).toContainText('Goes to 1 contact'); await expect(d).toContainText('Prices for Northfield School District'); await expect(d).toContainText('1 left out');
  expect(await d.evaluate((x) => x.scrollWidth - x.clientWidth)).toBeLessThanOrEqual(0); await d.getByRole('button', { name: 'Save draft' }).click(); await toast(page, 'Draft saved');
  await expect(page.getByRole('heading', { name: /Prices for/ })).toContainText('Draft'); await page.getByRole('button', { name: 'Approve' }).click(); await expect(page.getByRole('heading', { name: /Prices for/ })).toContainText('Approved');
  await expect(page.getByRole('link', { name: 'Open in mail app' })).toHaveAttribute('href', 'mailto:priya%40northfield.example?subject=Prices%20for%20Northfield%20School%20District&body=Hi%20Priya%2C%20here%20they%20are.');
  await page.getByRole('button', { name: 'I sent it' }).click(); await expect(page.getByRole('heading', { name: /Prices for/ })).toContainText('Finished');
  await page.getByRole('link', { name: 'Priya Lindqvist' }).click(); await expect(page.locator('.mid')).toContainText('Prices for Northfield School District');
});

test('details to check: home says so, "still right" takes one off the list, and undo puts it back', async ({ page }) => {
  await page.getByRole('link', { name: '3 records have details to check' }).click();
  const rows = page.locator('main .cards > li'); await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: 'Lily Whitcombe' })).toContainText('No email or phone'); await expect(rows.filter({ hasText: 'Grace Holloway' })).toContainText('Last confirmed');
  await page.getByRole('button', { name: 'Still right: Grace Holloway' }).click(); await expect(rows).toHaveCount(2);
  await page.locator('.toast', { hasText: 'Marked as right' }).getByRole('button', { name: 'Undo' }).click(); await expect(rows).toHaveCount(3);
  await page.getByRole('link', { name: 'Cedar & Finch Studio', exact: true }).click(); await expect(page.locator('.record .left')).toContainText('Details last confirmed');
  await page.getByRole('button', { name: 'Still right' }).click(); await toast(page, 'Marked as right'); await go(page, '/check'); await expect(rows).toHaveCount(2);
  await go(page, '/settings/general'); await page.getByLabel('Ask me to check details after this many days').fill('3650'); await page.getByLabel('Currency for new amounts').click(); await toast(page, 'Saved');
});

test('calls: the next one, consent, what came up, finish, and who hears about it', async ({ page }) => {
  await go(page, '/calls'); await expect(page.locator('main')).toContainText('In the queue');
  const queued = page.locator('main .tasks').nth(1).locator('li'); await expect(queued.first()).toContainText('Call Luis');
  await page.getByRole('button', { name: 'Skip: Call Luis about the other quote' }).click(); await expect(queued.first()).toContainText('Call Luis');
  await page.getByRole('link', { name: 'Call Priya about the maintenance contract' }).click();
  await expect(page.getByRole('heading', { name: 'Call Priya about the maintenance contract', level: 1 })).toBeVisible();
  const from = page.getByLabel('Call from'); await expect(from).toHaveValue('My iPhone, +1 312 555 0150'); await expect(page.locator('main')).not.toContainText('our own phone line');
  await from.selectOption('Sales line, +1 312 555 0151'); await expect(page.locator('main')).toContainText('our own phone line');
  const rec = page.getByRole('region', { name: 'Recording' });
  await rec.getByRole('button', { name: 'They agreed' }).click(); await expect(rec).toContainText('They agreed to be recorded');
  await rec.getByRole('button', { name: 'They took it back' }).click(); await expect(rec.getByRole('alert')).toContainText('Do not record');
  await page.getByRole('checkbox', { name: 'When does the board vote?' }).check(); await expect(page.getByRole('checkbox', { name: 'When does the board vote?' })).toBeChecked();
  const cues = page.getByRole('region', { name: 'Cue cards' }); await expect(cues).not.toContainText('came up');
  await page.getByLabel('Transcript').fill('The budget is tight this year. Cost matters to us.'); await expect(cues).toContainText('came up');
  await expect(page.getByRole('region', { name: 'Listen for' })).toContainText('The budget is tight this year.');
  await page.getByRole('region', { name: 'Listen for' }).getByLabel('Another word or phrase').fill('tight'); await page.getByRole('region', { name: 'Listen for' }).getByRole('button', { name: 'Add' }).click();
  await expect(page.getByRole('region', { name: 'Listen for' }).locator('li', { hasText: 'tight:' })).toBeVisible();
  await page.getByLabel('How did it go?').selectOption('reached'); await page.getByLabel('Next step').fill('Send the survey dates');
  await page.getByRole('button', { name: 'Finish call' }).click(); await toast(page, 'Call logged');
  await go(page, '/tasks'); await page.getByRole('button', { name: 'Completed' }).click(); await page.getByRole('link', { name: 'Call Priya about the maintenance contract' }).click();
  await page.getByRole('dialog').getByRole('link', { name: 'Open call screen' }).click();
  await expect(page.getByLabel('Transcript')).toHaveValue(/budget is tight/); await expect(page.getByLabel('Call from')).toHaveValue('Sales line, +1 312 555 0151');
  const hears = page.getByRole('region', { name: 'Who hears about it' }); await expect(hears).toContainText('Scout'); await expect(hears).toContainText('Inbox helper'); await expect(hears).toContainText('waiting for it to be read');
});

test('the numbers to call from can be changed', async ({ page }) => {
  await go(page, '/settings/general'); const box = page.getByLabel('Numbers you call from');
  await expect(box).toHaveValue('My iPhone: +1 312 555 0150\nSales line: +1 312 555 0151');
  await box.fill('My iPhone: +1 312 555 0150\nNew sales line: +1 312 555 0152'); await box.blur(); await toast(page, 'Saved');
  await go(page, '/calls'); await page.getByRole('link', { name: 'Call Priya about the maintenance contract' }).click();
  await expect(page.getByLabel('Call from').locator('option')).toHaveText(['My iPhone, +1 312 555 0150', 'New sales line, +1 312 555 0152']);
});

test('bots following a record: add one and stop it', async ({ page }) => {
  await openContact(page, 'Sofia Marek'); const box = page.getByRole('region', { name: 'Bots following' });
  await box.getByRole('button', { name: 'Add' }).click(); await box.getByLabel('Bot to add').selectOption('Scout'); await expect(box).toContainText('Scout');
  await box.getByRole('button', { name: 'Stop Scout following' }).click(); await expect(box).toContainText('None.');
});
