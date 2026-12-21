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
      const result = await client!.send(new GetSecretValueCommand({ SecretId: secretId }))
      if (result.SecretString) process.env[name] = result.SecretString
    }),
  )
}
