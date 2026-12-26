// The keys and address of the local database, from the Supabase CLI. Refuses
// anything that is not on this computer.
import { execFileSync } from "node:child_process";

export function getLocalSupabase() {
  const output = execFileSync("npx", ["supabase", "status", "-o", "json"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const status = JSON.parse(output.slice(output.indexOf("{")));
  if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(status.API_URL)) {
    throw new Error("This only runs against a local database");
  }
  return {
    url: status.API_URL,
    publishableKey: status.PUBLISHABLE_KEY,
    secretKey: status.SECRET_KEY,
  };
}
