const test = require("node:test");
const assert = require("node:assert/strict");
const { config } = require("../server/config");
const local = {
  DATABASE_URL: "postgresql://user:password@127.0.0.1:55432/findfix_test",
  CONTEXT_SIGNING_KEY: require("node:crypto").randomBytes(32).toString("hex"),
};
test("environment fails closed for production, external DB, wrong host and malformed port", () => {
  assert.equal(config(local).port, 3210);
  for (const override of [
    { NODE_ENV: "production" },
    { HOST: "0.0.0.0" },
    { PORT: "NaN" },
    { DATABASE_URL: "postgresql://prod/db" },
    { APP_ORIGIN: "https://example.org" },
    { CONTEXT_SIGNING_KEY: "" },
  ])
    assert.throws(() => config({ ...local, ...override }));
});
