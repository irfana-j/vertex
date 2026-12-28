import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager'

// Resolves NAME from AWS Secrets Manager when `${NAME}_SECRET_ID` is set (a
// secret name or ARN) and NAME itself isn't already set directly — so a
// plaintext value in .env still wins for local/dev use, and nothing changes
// for a deployment that doesn't opt into this. Credentials come from the
// default AWS SDK chain (an EC2 instance's own attached IAM role, or an ECS
// task role) — no access keys belong in .env for this.
let client: SecretsManagerClient | null = null

export async function resolveSecretEnvVars(names: string[]): Promise<void> {
  const pending = names.filter((name) => !process.env[name] && process.env[`${name}_SECRET_ID`])
  if (pending.length === 0) return
  client ??= new SecretsManagerClient({ region: process.env.AWS_REGION })
  await Promise.all(
    pending.map(async (name) => {
      const secretId = process.env[`${name}_SECRET_ID`]!
      try {
        const result = await client!.send(new GetSecretValueCommand({ SecretId: secretId }))
        let value = result.SecretString?.trim()
        if (!value) {
          console.error(`[secrets] ${name}_SECRET_ID (${secretId}) returned no SecretString — is it stored as SecretBinary?`)
          return
        }
        // The console's "Key/value pairs" tab (the default) stores the secret as a JSON
        // object, not the raw string a Bearer header needs — e.g. {"token":"abc123"}
        // ends up sent as `Bearer {"token":"abc123"}`, which the upstream rejects with a
        // 401. Unwrap it automatically when there's exactly one key to unwrap to.
        if (value.startsWith('{')) {
          try {
            const parsed = JSON.parse(value) as Record<string, unknown>
            const keys = Object.keys(parsed)
            const single = keys.length === 1 ? parsed[keys[0]] : parsed[name]
            if (typeof single === 'string' && single.trim()) {
              value = single.trim()
            } else {
              console.error(
                `[secrets] ${name}_SECRET_ID (${secretId}) looks like a JSON key/value secret (keys: ${keys.join(', ')}) ` +
                  `that could not be unwrapped automatically — recreate it as a single plaintext value instead.`,
              )
            }
          } catch {
            // Not actually JSON — a token that just happens to start with "{" — use as-is.
          }
        }
        process.env[name] = value
      } catch (err) {
        console.error(`[secrets] Failed to resolve ${name} from Secrets Manager (${secretId}):`, err)
      }
    }),
  )
}
