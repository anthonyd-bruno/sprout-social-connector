// Thin client for the Sprout Social Public API (https://api.sproutsocial.com/docs).
import { execFileSync } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

const BASE = (process.env.SPROUT_API_BASE || "https://api.sproutsocial.com").replace(/\/$/, "");
const KEYCHAIN_SERVICE = "sprout-social-connector";
const MAX_SIMPLE_UPLOAD = 50 * 1024 * 1024;

const MIME = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".webp": "image/webp", ".heic": "image/heic", ".avif": "image/avif",
  ".mp4": "video/mp4", ".mov": "video/quicktime", ".avi": "video/x-msvideo",
  ".mpeg": "video/mpeg", ".mpg": "video/mpeg", ".webm": "video/webm", ".mkv": "video/x-matroska",
  ".pdf": "application/pdf", ".srt": "application/x-subrip",
};

let cachedToken;
export function getToken() {
  if (cachedToken) return cachedToken;
  let token = process.env.SPROUT_API_TOKEN?.trim();
  if (!token && process.platform === "darwin") {
    try {
      token = execFileSync("security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-w"], {
        encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    } catch { /* not in keychain */ }
  }
  if (!token) {
    throw new Error(
      `No Sprout API token found. Store one in the macOS Keychain under the service name "${KEYCHAIN_SERVICE}" ` +
      `(see README) or set the SPROUT_API_TOKEN environment variable.`
    );
  }
  cachedToken = token;
  return token;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function api(method, urlPath, { json, form } = {}) {
  const headers = { Authorization: `Bearer ${getToken()}`, Accept: "application/json" };
  let body;
  if (json !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(json); }
  if (form) body = form;
  // Only GETs are retried: retrying a POST that may have landed could create duplicate drafts.
  const attempts = method === "GET" ? 4 : 1;
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    let res;
    try {
      res = await fetch(`${BASE}${urlPath}`, { method, headers, body });
    } catch (e) {
      lastErr = new Error(`Network error calling Sprout (${method} ${urlPath}): ${e.message}`);
      if (i < attempts - 1) { await sleep(1000 * 2 ** i); continue; }
      throw lastErr;
    }
    const text = await res.text();
    let data; try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
    if (res.ok) return { status: res.status, data };
    lastErr = new Error(`Sprout API ${res.status} on ${method} ${urlPath}: ${text.slice(0, 800) || res.statusText}`);
    lastErr.status = res.status;
    if ((res.status === 429 || res.status >= 500) && i < attempts - 1) { await sleep(1500 * 2 ** i); continue; }
    throw lastErr;
  }
  throw lastErr;
}

let cachedCustomerId;
export async function customerId() {
  if (cachedCustomerId) return cachedCustomerId;
  if (process.env.SPROUT_CUSTOMER_ID) return (cachedCustomerId = process.env.SPROUT_CUSTOMER_ID.trim());
  const { data } = await api("GET", "/v1/metadata/client");
  const list = data.data || [];
  if (list.length === 0) throw new Error("This token has no Sprout customers attached.");
  if (list.length > 1) {
    throw new Error(
      "This token can see several Sprout customers; set SPROUT_CUSTOMER_ID to one of: " +
      list.map((c) => `${c.customer_id} (${c.name})`).join(", ")
    );
  }
  return (cachedCustomerId = String(list[0].customer_id));
}

export async function listProfiles() {
  const cid = await customerId();
  const [profiles, groups] = await Promise.all([
    api("GET", `/v1/${cid}/metadata/customer`),
    api("GET", `/v1/${cid}/metadata/customer/groups`),
  ]);
  return { profiles: profiles.data.data || [], groups: groups.data.data || [] };
}

export async function listTags() {
  const cid = await customerId();
  const { data } = await api("GET", `/v1/${cid}/metadata/customer/tags`);
  return data.data || [];
}

export async function uploadMedia({ filePath, url }) {
  const cid = await customerId();
  const form = new FormData();
  if (url) {
    form.append("media_url", url);
  } else {
    const info = await stat(filePath);
    if (info.size > MAX_SIMPLE_UPLOAD) {
      throw new Error(`File is ${(info.size / 1048576).toFixed(1)} MiB; this connector only supports uploads up to 50 MiB.`);
    }
    const ext = path.extname(filePath).toLowerCase();
    const type = MIME[ext];
    if (!type) throw new Error(`Unsupported file type "${ext}". Supported: ${Object.keys(MIME).join(" ")}`);
    form.append("media", new Blob([await readFile(filePath)], { type }), path.basename(filePath));
  }
  const { data } = await api("POST", `/v1/${cid}/media/`, { form });
  return (data.data || [])[0] || data;
}

export async function createPost(payload) {
  const cid = await customerId();
  const { data } = await api("POST", `/v1/${cid}/publishing/posts`, { json: payload });
  return data.data || [];
}

export async function getPost(id) {
  const cid = await customerId();
  const { data } = await api("GET", `/v1/${cid}/publishing/posts/${encodeURIComponent(id)}`);
  return data.data || [];
}
