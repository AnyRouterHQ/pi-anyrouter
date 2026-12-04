import assert from "node:assert/strict"
import test from "node:test"
import { deviceLogin, oauthConfig } from "../src/login.mjs"

function mockServer(tokenReplies) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    const path = String(url).split("/auth/cli/device/")[1]
    const body = JSON.parse(init.body)
    calls.push({ path, body })
    const reply =
      path === "start"
        ? { status: 200, json: { device_code: "dc", user_code: "ABCD-1234", verification_uri: "https://anyrouter.dev/cli/device", verification_uri_complete: "https://anyrouter.dev/cli/device?code=ABCD-1234", interval: 5, expires_in: 600 } }
        : tokenReplies.shift()
    return { ok: reply.status < 400, status: reply.status, json: async () => reply.json }
  }
  return { calls, restore: () => (globalThis.fetch = original) }
}

const pending = { status: 428, json: { error: { code: "authorization_pending" } } }
const noSleep = { sleep: async () => {} }

test("device login shows the code, polls while pending, and returns the key", async () => {
  const server = mockServer([pending, { status: 200, json: { key: "sk-ar-v1-abc", user_id: "u" } }])
  const shown = []
  try {
    const key = await deviceLogin({ onDeviceCode: (c) => shown.push(c) }, noSleep)
    assert.equal(key, "sk-ar-v1-abc")
    assert.deepEqual(shown, [{ userCode: "ABCD-1234", verificationUri: "https://anyrouter.dev/cli/device?code=ABCD-1234" }])
    assert.deepEqual(server.calls.map((c) => c.path), ["start", "token", "token"])
    assert.equal(server.calls[0].body.tool, "pi")
    assert.equal(server.calls[1].body.device_code, "dc")
  } finally {
    server.restore()
  }
})

test("slow_down widens the poll interval", async () => {
  const server = mockServer([{ status: 428, json: { error: { code: "slow_down" } } }, { status: 200, json: { key: "sk-ar-v1-x" } }])
  const waits = []
  try {
    await deviceLogin({ onDeviceCode() {} }, { sleep: async (ms) => waits.push(ms) })
    assert.deepEqual(waits, [5000, 10000])
  } finally {
    server.restore()
  }
})

test("a denied or expired code fails with a clear message", async () => {
  for (const [code, pattern] of [["access_denied", /denied/], ["expired_token", /expired/]]) {
    const server = mockServer([{ status: 400, json: { error: { code } } }])
    try {
      await assert.rejects(deviceLogin({ onDeviceCode() {} }, noSleep), pattern)
    } finally {
      server.restore()
    }
  }
})

test("a failed start is reported", async () => {
  const original = globalThis.fetch
  globalThis.fetch = async () => ({ ok: false, status: 500, json: async () => ({ error: { message: "boom" } }) })
  try {
    await assert.rejects(deviceLogin({ onDeviceCode() {} }, noSleep), /could not start: boom/)
  } finally {
    globalThis.fetch = original
  }
})

test("oauth config stores the key as the access token and returns it as the api key", async () => {
  const server = mockServer([{ status: 200, json: { key: "sk-ar-v1-abc" } }])
  try {
    const oauth = oauthConfig(noSleep)
    const credentials = await oauth.login({ onDeviceCode() {} })
    assert.equal(oauth.getApiKey(credentials), "sk-ar-v1-abc")
    assert.ok(credentials.expires > Date.now())
    const refreshed = await oauth.refreshToken(credentials)
    assert.equal(refreshed.access, "sk-ar-v1-abc")
  } finally {
    server.restore()
  }
})
