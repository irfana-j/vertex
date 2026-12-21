// The real entrypoint (see Dockerfile / package.json "start") — resolves
// any Secrets-Manager-backed env vars into process.env BEFORE index.ts (and
// everything it imports, including symphonyProxy.ts's module-level CONFIG)
// gets evaluated. A plain top-of-file await in index.ts itself would be too
// late: ESM hoists static imports, so symphonyProxy's CONFIG would already
// have read process.env by the time any of index.ts's own code ran.
import { resolveSecretEnvVars } from './secrets.js'

await resolveSecretEnvVars(['SYMPHONY_BEARER_TOKEN', 'SYMPHONY_V2_BEARER_TOKEN', 'SYMPHONY_PASSWORD', 'SYMPHONY_V2_PASSWORD'])
await import('./index.js')
