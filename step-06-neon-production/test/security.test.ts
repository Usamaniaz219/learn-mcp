// Prompt 8: the rest of the security review, as tests.
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { BASE } from "./auth-helpers";

describe("security", () => {
  it("serves the sign-in and consent pages with anti-framing and no-store headers", async () => {
    for (const path of ["/sign-in", "/consent"]) {
      const res = await exports.default!.fetch(`${BASE}${path}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
      expect(res.headers.get("x-frame-options")).toBe("DENY");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    }
  });

  it("refuses a sign-up posted from another website (CSRF)", async () => {
    const res = await exports.default!.fetch(`${BASE}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { origin: "https://evil.example.org", "content-type": "application/json" },
      body: JSON.stringify({ name: "Eve", email: "eve@example.org", password: "a-long-password" }),
    });
    expect(res.status).toBe(403);
  });

  it("refuses passwords shorter than 8 characters", async () => {
    const res = await exports.default!.fetch(`${BASE}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { origin: BASE, "content-type": "application/json" },
      body: JSON.stringify({ name: "Ann", email: "ann@example.org", password: "short" }),
    });
    expect(res.status).toBe(400);
  });

  it("answers a browser's CORS preflight on /mcp without a token, and gives no data", async () => {
    const res = await exports.default!.fetch(`${BASE}/mcp`, {
      method: "OPTIONS",
      headers: { origin: "http://localhost:6274", "access-control-request-method": "POST", host: "localhost:5173" },
    });
    expect(res.status).toBeLessThan(300);
    expect(await res.text()).toBe("");
  });
});
