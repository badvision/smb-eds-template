/**
 * EDS Edge Relay — shared, provider-hosted Cloudflare Worker.
 *
 * Accepts form/tool submissions from `smart-form` and `interactive-tool`
 * blocks published on any EDS site. Per submission it:
 *   1. resolves the destination from the site's *published* wiring.json
 *      (anti-open-relay: the client-supplied `email` is NEVER used),
 *   2. verifies the Cloudflare Turnstile token (when a secret is set),
 *   3. logs the lead to D1 (`leads`),
 *   4. routes delivery: bound webhook first, else Resend email, else D1 only.
 *
 * Free-tier capacity (Workers 100K req/day, D1 100K writes/day,
 * Resend 3K emails/mo) is scoped capacity, not an SLA.
 */

const TURNSTILE_VERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const RESEND_API = "https://api.resend.com/emails";
const MAX_BODY_BYTES = 1_000_000; // 1 MB cap keeps the shared endpoint well-behaved
const MAX_SHEET_HOPS = 5; // bound for following paginated multi-sheet pages

/**
 * Derive logging-friendly `site`/`org` names from an EDS hostname
 * (`{ref}--{site}--{org}.aem.live` / `.aem.page`, or bare `{site}.aem.live`).
 * Used only for logging/D1 — never for authorization.
 */
function namesFromHost(hostname) {
  let name = hostname.replace(/\.aem\.(?:live|page)$/, "");
  const first = name.indexOf("--");
  if (first !== -1) name = name.slice(first + 2); // strip a leading "{ref}--"
  const orgSep = name.lastIndexOf("--");
  if (orgSep > 0) {
    return { site: name.slice(0, orgSep), org: name.slice(orgSep + 2) };
  }
  return { site: name || hostname, org: "" };
}

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      // Public write endpoint: the smart-form block POSTs here cross-origin
      // (site origin → workers.dev), so every response carries CORS.
      "Access-Control-Allow-Origin": "*",
    },
  });
}

const jsonError = (status, error) => json(status, { ok: false, error });

/**
 * Fetch the site's published wiring.json (Helix multi-sheet envelope with
 * `wires` + `bindings` sheets) and return the `bindings` row whose `blockId`
 * matches. Returns `null` if the site is unreachable or the block is
 * unbound. Follows the sheet's `href` (Helix pagination / full-sheet link)
 * with a hard hop cap.
 */
async function findBindingRow(wiringUrl, blockId) {
  let url = wiringUrl;
  for (let hop = 0; hop < MAX_SHEET_HOPS && url; hop++) {
    const res = await fetch(url);
    if (!res.ok) return null; // 404 site/page, 410, CDN error, ...
    const doc = await res.json();
    // Multi-sheet envelope → `bindings` sheet; a `href` follow-up returns
    // the bare sheet document instead.
    const sheet = doc[":type"] === "multi-sheet" ? doc.bindings : doc;
    const row = sheet?.data?.find((r) => r?.blockId === blockId);
    if (row) return row;
    if (!sheet?.href) return null; // no binding row and nowhere further to look
    url = new URL(sheet.href, url).href;
  }
  return null;
}

/**
 * Turnstile siteverify. Returns true only on `success: true`.
 * Network/parse errors are treated as failure (fail closed).
 */
async function verifyTurnstile(secret, token) {
  try {
    const res = await fetch(TURNSTILE_VERIFY, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ response: token, secret }),
    });
    const result = await res.json();
    return result.success === true;
  } catch {
    return false;
  }
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[c]);
}

/** Simple two-column table of the submitted field values for the email body. */
function leadTableHtml(data) {
  const entries =
    data && typeof data === "object" && !Array.isArray(data)
      ? Object.entries(data)
      : [["value", JSON.stringify(data ?? null)]];
  const rows = entries
    .map(
      ([k, v]) =>
        `<tr><th style="text-align:left;padding:4px 12px 4px 0;white-space:nowrap">${escapeHtml(k)}</th>` +
        `<td style="padding:4px 0">${escapeHtml(v)}</td></tr>`
    )
    .join("");
  return `<table border="0" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-family:sans-serif;font-size:14px">${rows}</table>`;
}

/**
 * Deliver the lead by email via Resend. Returns null on success,
 * or an error string on failure.
 */
async function deliverEmail(env, binding, site, data, id) {
  const res = await fetch(RESEND_API, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: env.RESEND_FROM,
      to: [binding.notifyEmail],
      subject: `New submission from ${site}`,
      html: `<p>Lead #${id} (block <code>${escapeHtml(binding.blockId)}</code>):</p>${leadTableHtml(data)}`,
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    return `email delivery failed (HTTP ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ""})`;
  }
  return null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      // CORS preflight for the browser smart-form POST.
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "content-type",
          "Access-Control-Max-Age": "86400",
        },
      });
    }
    if (request.method !== "POST" || (url.pathname !== "/submit" && url.pathname !== "/")) {
      return jsonError(405, "method not allowed (POST /submit)");
    }

    // ---- Parse & validate the submission -----------------------------------
    let body;
    try {
      const raw = await request.text();
      if (raw.length > MAX_BODY_BYTES) return jsonError(413, "body too large");
      body = JSON.parse(raw);
    } catch {
      return jsonError(400, "invalid json body");
    }

    const { wiringUrl, blockId, data, turnstileToken } = body;
    // NOTE: `body.email` is intentionally ignored (anti-open-relay, below).
    if (!wiringUrl || !blockId) {
      return jsonError(400, "missing wiringUrl or blockId");
    }
    let wiring;
    try {
      wiring = new URL(wiringUrl);
    } catch {
      return jsonError(400, "invalid wiringUrl");
    }
    if (
      wiring.protocol !== "https:" ||
      (!wiring.hostname.endsWith(".aem.live") && !wiring.hostname.endsWith(".aem.page")) ||
      wiring.pathname !== "/config/wiring.json"
    ) {
      return jsonError(400, "invalid wiringUrl");
    }

    // For logging/D1 only: client-supplied `site` wins, else derive from the
    // wiringUrl host (`main--{site}--{org}.aem.live` → site `{site}`, org `{org}`).
    const names = namesFromHost(wiring.hostname);
    const site =
      typeof body.site === "string" && body.site.trim() ? body.site : names.site;
    const org = names.org;

    // ---- 1) Anti-open-relay: resolve the destination SERVER-SIDE -----------
    // The destination must come from the site's own published wiring.json,
    // never from the request body. A binding is only "authorized" if the
    // site itself bound a notifyEmail or webhookUrl to this blockId.
    let binding = null;
    try {
      binding = await findBindingRow(wiringUrl, String(blockId));
    } catch {
      binding = null; // network/DNS failure → fail closed
    }
    if (!binding || (!binding.notifyEmail && !binding.webhookUrl)) {
      return jsonError(403, "unauthorized destination");
    }

    // ---- 2) Turnstile: enforced when a secret is set, else dev-mode skip ---
    let turnstile = "skipped (no secret configured)";
    if (env.TURNSTILE_SECRET_KEY) {
      if (!turnstileToken || !(await verifyTurnstile(env.TURNSTILE_SECRET_KEY, turnstileToken))) {
        return jsonError(403, "turnstile failed");
      }
      turnstile = "passed";
    }

    // ---- 3) Log the lead to D1 ---------------------------------------------
    if (!env.LEADS_DB) return jsonError(500, "LEADS_DB binding is not configured");
    let id;
    try {
      const stmt = env.LEADS_DB.prepare(
        "INSERT INTO leads (site, org, block_id, payload, email) VALUES (?, ?, ?, ?, ?)"
      );
      const result = await stmt
        .bind(site, org, String(blockId), JSON.stringify(data ?? {}), binding.notifyEmail ?? null)
        .run();
      id = result.meta.last_row_id;
    } catch (err) {
      return jsonError(500, `failed to log lead: ${err.message}`);
    }

    // ---- 4) Route delivery: bound webhook first, else Resend email ----------
    const lead = {
      id,
      site,
      org,
      blockId: String(blockId),
      data: data ?? {},
      turnstile,
      createdAt: new Date().toISOString(),
    };
    let routed = "d1";
    const webhookUrl = binding.webhookUrl;
    if (typeof webhookUrl === "string" && webhookUrl) {
      let target;
      try {
        target = new URL(webhookUrl);
      } catch {
        target = null;
      }
      // A webhookUrl pointing at this relay is the runbook §4 per-form relay
      // target (the block POSTs here). The lead is already logged above —
      // re-POSTing it to this Worker would loop (this Worker rejects the lead
      // body with 400 and would fail the original submission), so a self
      // binding is treated as logged-only.
      const selfTarget = target !== null && target.host === url.host;
      if (!selfTarget) {
        if (target && (target.protocol === "https:" || target.protocol === "http:")) {
          const res = await fetch(target.href, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(lead),
          });
          if (!res.ok) return jsonError(502, `webhook delivery failed (HTTP ${res.status})`);
          routed = "d1+webhook";
        } else {
          return jsonError(502, "webhook delivery failed (invalid URL)");
        }
      }
    } else if (env.RESEND_API_KEY && env.RESEND_FROM && binding.notifyEmail) {
      const err = await deliverEmail(env, binding, site, data, id);
      if (err) return jsonError(502, err);
      routed = "d1+email";
    }

    // `confirmationMessage` (when the site bound one) lets smart-form render
    // its inline confirmation without a second fetch.
    return json(200, {
      ok: true,
      id,
      routed,
      ...(typeof binding.confirmationMessage === "string"
        ? { confirmationMessage: binding.confirmationMessage }
        : {}),
    });
  },
};
