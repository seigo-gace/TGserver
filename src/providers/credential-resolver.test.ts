import test from "node:test";
import assert from "node:assert/strict";
import {
  CredentialResolutionError,
  EnvironmentCredentialResolver,
} from "./credential-resolver";

test("environment credential resolver returns only the referenced allow-listed secret value", () => {
  const resolver = new EnvironmentCredentialResolver({
    TGS_VNEXT_BOT_A_TOKEN: "  secret-a  ",
    TGS_VNEXT_BOT_B_TOKEN: "secret-b",
  });
  assert.equal(resolver.resolve("env:TGS_VNEXT_BOT_A_TOKEN"), "secret-a");
  assert.equal(resolver.resolve("env:TGS_VNEXT_BOT_B_TOKEN"), "secret-b");
});

test("arbitrary environment variable references are rejected even when configured", () => {
  const resolver = new EnvironmentCredentialResolver({
    TGS_VNEXT_BOT_A_TOKEN: "secret-a",
    DATABASE_URL: "postgres://sensitive",
    INTERNAL_SERVICE_TOKEN: "service-secret",
  });

  for (const ref of ["env:DATABASE_URL", "env:INTERNAL_SERVICE_TOKEN"]) {
    assert.throws(
      () => resolver.resolve(ref),
      (error: unknown) => error instanceof CredentialResolutionError
        && error.code === "CREDENTIAL_REF_NOT_ALLOWED"
        && String(error).includes("postgres://sensitive") === false
        && String(error).includes("service-secret") === false,
    );
  }
});

test("missing or unsupported credential references fail closed without exposing secret values", () => {
  const resolver = new EnvironmentCredentialResolver({
    TGS_VNEXT_BOT_A_TOKEN: "super-secret-value",
  });

  for (const ref of ["", "TGS_VNEXT_BOT_A_TOKEN", "env:lowercase", "file:/tmp/token"]) {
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
    () => resolver.resolve("env:TGS_VNEXT_BOT_B_TOKEN"),
    (error: unknown) => error instanceof CredentialResolutionError
      && error.code === "CREDENTIAL_NOT_CONFIGURED",
  );
});

test("runtime composition can inject a different explicit allow-list without enabling arbitrary env access", () => {
  const resolver = new EnvironmentCredentialResolver(
    { TGS_CUSTOM_PROVIDER_TOKEN: "custom-secret", DATABASE_URL: "db-secret" },
    new Set(["env:TGS_CUSTOM_PROVIDER_TOKEN"]),
  );
  assert.equal(resolver.resolve("env:TGS_CUSTOM_PROVIDER_TOKEN"), "custom-secret");
  assert.throws(
    () => resolver.resolve("env:DATABASE_URL"),
    (error: unknown) => error instanceof CredentialResolutionError
      && error.code === "CREDENTIAL_REF_NOT_ALLOWED",
  );
});
