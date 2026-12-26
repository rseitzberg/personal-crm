// Two migrations with the same number: the second one never runs on a database
// that already has the first. Adapted from Quorumplane.
import { readdirSync } from "node:fs";

const files = readdirSync("supabase/migrations").filter((file) =>
  file.endsWith(".sql"),
);
const problems = [];
const seen = new Map();
for (const file of files) {
  const number = file.match(/^(\d{14})_[\w-]+\.sql$/)?.[1];
  if (!number) {
    problems.push(`${file} is not named <14 digits>_<name>.sql`);
  } else if (seen.has(number)) {
    problems.push(`${file} has the same number as ${seen.get(number)}`);
  } else {
    seen.set(number, file);
  }
}
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`ok   ${files.length} migrations, each with its own number`);
