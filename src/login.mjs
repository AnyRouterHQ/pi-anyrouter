import { OFFICIAL_BASE_URL, attributionHeaders } from "./config.mjs"

const AUTH_URL = `${OFFICIAL_BASE_URL}/auth/cli/device`
const REQUEST_TIMEOUT_MS = 15_000
const SLOW_DOWN_STEP_MS = 5_000

/** An sk-ar- key does not expire. Pi wants a timestamp, so use a distant one. */
const KEY_LIFETIME_MS = 10 * 365 * 24 * 60 * 60 * 1000

async function post(path, body) {
  const response = await fetch(`${AUTH_URL}/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...attributionHeaders() },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  let data = {}
  try {
    data = await response.json()
  } catch {
    // A non-JSON body is reported by status below.
  }
  return { ok: response.ok, status: response.status, data }
}

function errorCode(data) {
  return data?.error?.code ?? data?.code
}

function errorMessage(data, status) {
  return data?.error?.message ?? data?.message ?? `HTTP ${status}`
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Device-code login against `/api/v1/auth/cli/device`.
 * Starts a code, shows it to the user, then polls `/token` until the user
 * approves in the browser. Resolves the minted `sk-ar-v1-` key.
 * `sleep` is injectable so tests do not wait for real intervals.
 */
export async function deviceLogin(callbacks, { sleep = wait } = {}) {
  const start = await post("start", { tool: "pi", key_label: "pi" })
  const session = start.data
  if (!start.ok || !session.device_code) {
    throw new Error(`AnyRouter sign-in could not start: ${errorMessage(session, start.status)}`)
  }

  callbacks.onDeviceCode({
    userCode: session.user_code,
    verificationUri: session.verification_uri_complete ?? session.verification_uri,
  })

  let intervalMs = Math.max(1, session.interval ?? 5) * 1000
  const deadline = Date.now() + (session.expires_in ?? 600) * 1000

  while (Date.now() < deadline) {
    await sleep(intervalMs)
    const poll = await post("token", { device_code: session.device_code })
    if (poll.ok && typeof poll.data.key === "string") return poll.data.key
    const code = errorCode(poll.data)
    if (code === "authorization_pending") continue
    if (code === "slow_down") {
      intervalMs += SLOW_DOWN_STEP_MS
      continue
    }
    if (code === "access_denied") throw new Error("AnyRouter sign-in was denied.")
    if (code === "expired_token") throw new Error("AnyRouter sign-in code expired. Run /login again.")
    throw new Error(`AnyRouter sign-in failed: ${errorMessage(poll.data, poll.status)}`)
  }
  throw new Error("AnyRouter sign-in timed out. Run /login again.")
}

/** Pi `oauth` block for `registerProvider`. The key is stored in pi's auth file. */
export function oauthConfig(options) {
  return {
    name: "AnyRouter",
    async login(callbacks) {
      const key = await deviceLogin(callbacks, options)
      return { refresh: key, access: key, expires: Date.now() + KEY_LIFETIME_MS }
    },
    async refreshToken(credentials) {
      return { ...credentials, expires: Date.now() + KEY_LIFETIME_MS }
    },
    getApiKey(credentials) {
      return credentials.access
    },
  }
}
