export interface CredentialResolver {
  resolve(credentialRef: string): string | Promise<string>;
}

export class CredentialResolutionError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "CredentialResolutionError";
  }
}

function required(value: string, code: string): string {
  const normalized = value.trim();
  if (!normalized) throw new CredentialResolutionError(code);
  return normalized;
}

function logicalRef(value: string): string {
  const normalized = required(value, "CREDENTIAL_REF_REQUIRED");
  if (!/^[a-z][a-z0-9._-]{2,127}$/.test(normalized)) {
    throw new CredentialResolutionError("CREDENTIAL_REF_UNSUPPORTED");
  }
  return normalized;
}

function envName(value: string): string {
  const normalized = required(value, "CREDENTIAL_ENV_NAME_REQUIRED");
  if (!/^[A-Z][A-Z0-9_]{2,127}$/.test(normalized)) {
    throw new CredentialResolutionError("CREDENTIAL_ENV_NAME_INVALID");
  }
  return normalized;
}

export const DEFAULT_ENV_CREDENTIAL_BINDINGS = new Map<string, string>([
  ["tg-vnext-bot-a", "TGS_VNEXT_BOT_A_TOKEN"],
  ["tg-vnext-bot-b", "TGS_VNEXT_BOT_B_TOKEN"],
]);

/**
 * Resolves a logical credential reference through an explicit runtime binding.
 *
 * Durable state never stores an environment-variable name. A database value can
 * only select a logical ref present in the injected binding map, and that map is
 * the sole authority that chooses which process environment variable is read.
 * Raw secrets are returned only to the provider transport boundary and are never
 * persisted or embedded in errors.
 */
export class EnvironmentCredentialResolver implements CredentialResolver {
  private readonly bindings: ReadonlyMap<string, string>;

  constructor(
    private readonly env: Readonly<Record<string, string | undefined>> = process.env,
    bindings: ReadonlyMap<string, string> = DEFAULT_ENV_CREDENTIAL_BINDINGS,
  ) {
    const normalized = new Map<string, string>();
    for (const [refInput, envInput] of bindings) {
      const ref = logicalRef(refInput);
      const name = envName(envInput);
      if (normalized.has(ref)) throw new CredentialResolutionError("CREDENTIAL_REF_BINDING_DUPLICATE");
      normalized.set(ref, name);
    }
    this.bindings = normalized;
  }

  resolve(credentialRef: string): string {
    const ref = logicalRef(credentialRef);
    const name = this.bindings.get(ref);
    if (!name) throw new CredentialResolutionError("CREDENTIAL_REF_NOT_ALLOWED");
    const value = this.env[name]?.trim() ?? "";
    if (!value) throw new CredentialResolutionError("CREDENTIAL_NOT_CONFIGURED");
    return value;
  }
}
