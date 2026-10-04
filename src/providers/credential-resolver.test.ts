import test from "node:test";
import assert from "node:assert/strict";
import {
  CredentialResolutionError,
  EnvironmentCredentialResolver,
} from "./credential-resolver";

test("logical credential refs resolve only through the explicit runtime binding map", () => {
  const resolver = new EnvironmentCredentialResolver({
    TGS_VNEXT_BOT_A_TOKEN: "  secret-a  ",
    TGS_VNEXT_BOT_B_TOKEN: "secret-b",
  });
  assert.equal(resolver.resolve("tg-vnext-bot-a"), "secret-a");
  assert.equal(resolver.resolve("tg-vnext-bot-b"), "secret-b");
});

test("durable refs cannot name arbitrary environment variables", () => {
  const resolver = new EnvironmentCredentialResolver({
    TGS_VNEXT_BOT_A_TOKEN: "secret-a",
    DATABASE_URL: "postgres://sensitive",
    INTERNAL_SERVICE_TOKEN: "service-secret",
  });

  for (const ref of ["env:DATABASE_URL", "env:INTERNAL_SERVICE_TOKEN", "DATABASE_URL"]) {
    assert.throws(
      () => resolver.resolve(ref),
      (error: unknown) => error instanceof CredentialResolutionError
        && ["CREDENTIAL_REF_UNSUPPORTED", "CREDENTIAL_REF_NOT_ALLOWED"].includes(error.code)
        && String(error).includes("postgres://sensitive") === false
        && String(error).includes("service-secret") === false,
    );
  }
});

test("missing or unbound logical credential refs fail closed without exposing secret values", () => {
  const resolver = new EnvironmentCredentialResolver({
    TGS_VNEXT_BOT_A_TOKEN: "super-secret-value",
  });

  for (const ref of ["", "file:/tmp/token", "unknown-ref"]) {
    assert.throws(
      () => resolver.resolve(ref),
      (error: unknown) => {
        assert.ok(error instanceof CredentialResolutionError);
        assert.equal(String(error).includes("super-secret-value"), false);
        return true;
      },
    );
  }

  assert.throws(
    () => resolver.resolve("tg-vnext-bot-b"),
    (error: unknown) => error instanceof CredentialResolutionError
      && error.code === "CREDENTIAL_NOT_CONFIGURED",
  );
});

test("runtime composition can inject another logical binding without granting database-controlled env access", () => {
  const resolver = new EnvironmentCredentialResolver(
    { TGS_CUSTOM_PROVIDER_TOKEN: "custom-secret", DATABASE_URL: "db-secret" },
    new Map([["custom-provider", "TGS_CUSTOM_PROVIDER_TOKEN"]]),
  );
  assert.equal(resolver.resolve("custom-provider"), "custom-secret");
  assert.throws(
    () => resolver.resolve("database-url"),
    (error: unknown) => error instanceof CredentialResolutionError
      && error.code === "CREDENTIAL_REF_NOT_ALLOWED",
  );
});

test("invalid binding environment names fail during resolver construction", () => {
  assert.throws(
    () => new EnvironmentCredentialResolver({}, new Map([["custom-provider", "lowercase_name"]])),
    (error: unknown) => error instanceof CredentialResolutionError
      && error.code === "CREDENTIAL_ENV_NAME_INVALID",
  );
});
