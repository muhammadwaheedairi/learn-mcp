// Better Auth CLI config. Run with: npm run auth:generate
// This generates the schema SQL but doesn't apply it (migrations/ already has
// the schema). It's here so the CLI config matches what the Worker uses.
import { authOptions } from "./src/options";

// The CLI needs the config but won't use the database or membershipsOf, so
// give it stubs. The real values are in src/auth.ts.
export default authOptions({
  baseURL: "http://localhost:8787",
  membershipsOf: async () => [],
});
