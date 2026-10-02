import test from "node:test";
import assert from "node:assert/strict";
import {
  CredentialResolutionError,
  EnvironmentCredentialResolver,
} from "./credential-resolver";

test("environment credential resolver returns only the referenced secret value", () => {
  const resolver = new EnvironmentCredentialResolver({
    TGS_VNEXT_BOT_A_TOKEN: "  secret-a  ",
    TGS_VNEXT_BOT_B_TOKEN: "secret-b",
  });
  assert.equal(resolver.resolve("env:TGS_VNEXT_BOT_A_TOKEN"), "secret-a");
  assert.equal(resolver.resolve("env:TGS_VNEXT_BOT_B_TOKEN"), "secret-b");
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
