import assert from "node:assert/strict";
import test from "node:test";
import { getOidcCallbackErrorDetails } from "./oidc-callback-diagnostics.js";

test("returns stage, safe error name and safe error code without message", () => {
  const error = Object.assign(new Error("postgres://user:secret@example/db"), {
    code: "OIDC_PROTOCOL_ERROR"
  });

  const details = getOidcCallbackErrorDetails(error, "token_exchange_and_id_token_verification");

  assert.deepEqual(details, {
    stage: "token_exchange_and_id_token_verification",
    errorName: "Error",
    errorCode: "OIDC_PROTOCOL_ERROR"
  });
  assert.equal(JSON.stringify(details).includes("secret"), false);
});

test("omits unsafe error codes and names", () => {
  const error = Object.assign(new Error("sensitive"), {
    name: "Database Error: private",
    code: "postgres://user:password@host/db"
  });

  assert.deepEqual(
    getOidcCallbackErrorDetails(error, "identity_and_session_persistence"),
    { stage: "identity_and_session_persistence", errorName: "UnknownError" }
  );
});

test("handles non-Error values safely", () => {
  assert.deepEqual(
    getOidcCallbackErrorDetails("private-value", "callback_validation"),
    { stage: "callback_validation", errorName: "UnknownError" }
  );
});
