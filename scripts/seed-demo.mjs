// Fills an empty demo database with the same made-up data as the demo in the browser, through the same doors as the app and the bots.
import { execFileSync } from 'node:child_process';
import { fill } from '../web/src/demo/fill.ts';

const { DATABASE_URL, OWNER } = process.env, claims = JSON.stringify({ sub: OWNER });
const quote = (x) => (x == null ? 'null' : `'${(typeof x === 'string' ? x : JSON.stringify(x)).replaceAll("'", "''")}'`);
const sql = (text) => execFileSync('psql', [DATABASE_URL, '-XAtq', '-v', 'ON_ERROR_STOP=1'], { input: `select set_config('request.jwt.claims', ${quote(claims)}, false) \\g /dev/null\n${text};`, encoding: 'utf8' }).trim();
const run = (text) => JSON.parse(sql(text));

if (Number(sql('select count(*) from crm.contacts')) > 0) console.log('the demo already has data');
else {
  // no security key can be shown from a script, so the second step is off while an empty demo is being filled
  const step = (on) => sql(`update crm.settings set value = '${on}' where key = 'require_second_step'`);
  step(false);
  try { await fill({
    write: (ops, meta = {}) => run(`select crm_api.write(${quote(ops)}, ${quote(meta)})`),
    read: (action, args) => run(`select crm_api.read(${quote(action)}, ${quote(args)})`),
    addBot: (name) => run(`select crm_api.manage('add_bot', ${quote({ name })})`).key,
    bot: (key, ops, meta) => run(`select crm_api.bot(${quote(key)}, 'submit', ${quote({ ...meta, ops })})`),
  }); } finally { step(true); }
  console.log(`filled the demo: ${sql('select count(*) from crm.contacts')} contacts`);
}
