import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

test('the setup the owner pastes for the demo is the same setup the tests use, plus a password', () => {
  expect(readFileSync('supabase/demo-setup.sql', 'utf8').startsWith(readFileSync('supabase/roles.sql', 'utf8'))).toBe(true);
});
