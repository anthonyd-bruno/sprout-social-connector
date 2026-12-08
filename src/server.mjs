#!/usr/bin/env node
// Local MCP server: lets Claude create DRAFT posts in Sprout Social.
// Sprout's public API cannot publish; every post lands as a draft a person approves in Sprout.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as sprout from "./sprout.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Checked in this order, because Sprout's network_type for Instagram also contains "fb".
// Limits are guardrails, not gospel: edit them if a network changes its rules.
const NETWORKS = [
  { key: "instagram", match: /instagram/i, limit: 2200 },
  { key: "threads", match: /threads/i, limit: 500 },
  { key: "x", match: /twitter|^x$/i, limit: 280, urlLength: 23 },
  { key: "linkedin", match: /linkedin/i, limit: 3000 },
  { key: "tiktok", match: /tiktok/i, limit: 2200 },
  { key: "youtube", match: /youtube/i, limit: 5000 },
  { key: "pinterest", match: /pinterest/i, limit: 500 },
  { key: "google", match: /google/i, limit: 1500 },
  { key: "bluesky", match: /bluesky/i, limit: 300 },
  { key: "facebook", match: /facebook|^fb/i, limit: 63206 },
];
const SYNONYMS = { twitter: "x", ig: "instagram", insta: "instagram", fb: "facebook", li: "linkedin", gmb: "google", yt: "youtube" };

const networkOf = (p) => NETWORKS.find((n) => n.match.test(p.network_type || "")) || { key: (p.network_type || "unknown").toLowerCase() };

function countChars(text, net) {
  let t = text || "";
  if (net.urlLength) t = t.replace(/https?:\/\/\S+/g, "x".repeat(net.urlLength));
  return [...t].length;
}

// aliases.json is the shared team file; aliases.local.json holds one person's own additions and wins on a clash.
async function loadAliases() {
  const files = process.env.SPROUT_ALIASES_FILE
    ? [process.env.SPROUT_ALIASES_FILE]
    : [path.join(ROOT, "aliases.json"), path.join(ROOT, "aliases.local.json")];
  const merged = {};
  for (const file of files) {
    try {
      Object.assign(merged, JSON.parse(await readFile(file, "utf8")));
    } catch (e) {
      if (e.code !== "ENOENT") throw new Error(`${path.basename(file)} could not be read: ${e.message}`);
    }
  }
  return merged;
}

// tracking.json: { "domains": [...], "medium": "social", "sources": { "<network key>": "<utm_source>" } }
async function loadTracking() {
  try {
    const t = JSON.parse(await readFile(process.env.SPROUT_TRACKING_FILE || path.join(ROOT, "tracking.json"), "utf8"));
    return { domains: (t.domains || []).map((d) => d.toLowerCase()), medium: t.medium || "social", sources: t.sources || {} };
  } catch (e) {
    if (e.code === "ENOENT") return { domains: [], medium: "social", sources: {} };
    throw new Error(`tracking.json could not be read: ${e.message}`);
  }
}

// Adds utm_source / utm_medium (and utm_campaign when given) to links on tracked domains.
// Links that already carry any utm_ parameter are left exactly as written.
function tagLinks(text, netKey, tracking, campaign) {
  const tagged = [];
  const out = text.replace(/https?:\/\/[^\s<>"]+/g, (raw) => {
    const trail = raw.match(/[.,!?;:)\]]+$/)?.[0] || "";
    const bare = trail ? raw.slice(0, -trail.length) : raw;
    let u; try { u = new URL(bare); } catch { return raw; }
    const host = u.hostname.toLowerCase();
    if (!tracking.domains.some((d) => host === d || host.endsWith(`.${d}`))) return raw;
    if ([...u.searchParams.keys()].some((k) => k.toLowerCase().startsWith("utm_"))) return raw;
    u.searchParams.set("utm_source", tracking.sources[netKey] || netKey);
    u.searchParams.set("utm_medium", tracking.medium);
    if (campaign) u.searchParams.set("utm_campaign", campaign);
    tagged.push(u.toString());
    return u.toString() + trail;
  });
  return { text: out, tagged };
}

function describe(p, groups, aliases) {
  const groupName = (id) => groups.find((g) => g.group_id === id)?.name;
  return {
    customer_profile_id: p.customer_profile_id,
    network: networkOf(p).key,
    network_type: p.network_type,
    name: p.name,
    handle: p.native_name,
    groups: (p.groups || []).map((id) => ({ group_id: id, name: groupName(id) })),
    aliases: Object.entries(aliases).filter(([, id]) => Number(id) === p.customer_profile_id).map(([a]) => a),
  };
}

// Accepts a profile ID, an alias from aliases.json, a profile name/handle, or a network name when unambiguous.
function resolveProfile(ref, profiles, aliases) {
  const raw = String(ref).trim();
  const lower = raw.toLowerCase().replace(/^@/, "");
  const byId = (id) => profiles.find((p) => p.customer_profile_id === Number(id));
  if (/^\d+$/.test(raw)) {
    const p = byId(raw);
    if (!p) throw new Error(`No Sprout profile has the ID ${raw}.`);
    return p;
  }
  const aliasKey = Object.keys(aliases).find((a) => a.toLowerCase() === lower);
  if (aliasKey) {
    const p = byId(aliases[aliasKey]);
    if (!p) throw new Error(`Alias "${raw}" points to profile ID ${aliases[aliasKey]}, which this Sprout account does not have.`);
    return p;
  }
  const named = profiles.filter((p) => [p.name, p.native_name].some((n) => (n || "").toLowerCase().replace(/^@/, "") === lower));
  if (named.length === 1) return named[0];
  const netKey = SYNONYMS[lower] || lower;
  const candidates = named.length > 1 ? named : profiles.filter((p) => networkOf(p).key === netKey);
  if (candidates.length === 1) return candidates[0];
  if (candidates.length > 1) {
    throw new Error(
      `"${raw}" matches ${candidates.length} profiles: ` +
      candidates.map((p) => `${p.customer_profile_id} (${p.name}, ${p.network_type})`).join("; ") +
      `. Use the profile ID, or add an alias to aliases.json.`
    );
  }
  throw new Error(`No Sprout profile matches "${raw}". Call list_profiles to see what is available.`);
}

function toUtc(input) {
  if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(input.trim())) {
    throw new Error(`scheduled_time "${input}" has no time zone. Use ISO 8601 with an offset, e.g. 2026-12-09T09:30:00-06:00.`);
  }
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) throw new Error(`scheduled_time "${input}" is not a valid ISO 8601 date-time.`);
  if (d.getTime() < Date.now() + 2 * 60 * 1000) throw new Error(`scheduled_time ${d.toISOString()} is not far enough in the future.`);
  return d.toISOString().replace(/:\d{2}\.\d{3}Z$/, ":00Z");
}

const ok = (obj) => ({ content: [{ type: "text", text: JSON.stringify(obj, null, 2) }] });
const fail = (e) => ({ isError: true, content: [{ type: "text", text: e.message || String(e) }] });
const safe = (fn) => async (args) => { try { return ok(await fn(args)); } catch (e) { return fail(e); } };

const server = new McpServer({ name: "sprout-social", version: "0.1.0" });

server.registerTool("list_profiles", {
  description: "List the social profiles and groups in the Sprout Social account, with network, handle, profile ID and any aliases. Call this before create_draft to pick targets.",
  inputSchema: {},
  annotations: { readOnlyHint: true },
}, safe(async () => {
  const [{ profiles, groups }, aliases] = await Promise.all([sprout.listProfiles(), loadAliases()]);
  return { groups, profiles: profiles.map((p) => describe(p, groups, aliases)) };
}));

server.registerTool("list_tags", {
  description: "List active Sprout tags (campaigns and labels) that can be attached to a draft via tag_ids.",
  inputSchema: {},
  annotations: { readOnlyHint: true },
}, safe(async () => (await sprout.listTags()).filter((t) => t.active !== false)
  .map((t) => ({ tag_id: t.tag_id, text: t.text, type: t.type }))));

server.registerTool("upload_media", {
  description: "Upload an image, video or PDF to Sprout and get a media_id for create_draft. Give either a local file path (max 50 MiB) or a public URL. Sprout keeps unused uploads for about 24 hours, so upload right before creating the draft.",
  inputSchema: {
    path: z.string().optional().describe("Absolute path of a file on this computer"),
    url: z.string().url().optional().describe("Public http(s) URL of the file"),
  },
}, safe(async ({ path: filePath, url }) => {
  if (!filePath === !url) throw new Error("Give exactly one of path or url.");
  const r = await sprout.uploadMedia({ filePath, url });
  const ext = path.extname(filePath || new URL(url).pathname).toLowerCase();
  const media_type = ext === ".pdf" ? "DOCUMENT" : [".mp4", ".mov", ".avi", ".mpeg", ".mpg", ".webm", ".mkv"].includes(ext) ? "VIDEO" : "PHOTO";
  return { media_id: r.media_id, expiration_time: r.expiration_time, media_type };
}));

server.registerTool("create_draft", {
  description:
    "Create a DRAFT post on Sprout Social's publishing calendar, at a scheduled time, for one or more profiles. Nothing is published: a person must approve the draft in Sprout. " +
    "Use one call per network when the copy differs by network. Always show the user the final text, targets and time, and get their go-ahead, before calling this without dry_run.",
  inputSchema: {
    profiles: z.array(z.union([z.string(), z.number()])).min(1).describe("Targets: profile IDs, aliases, profile names, or a network name such as 'linkedin' when the account has only one"),
    text: z.string().describe("Post copy, exactly as it should appear"),
    scheduled_time: z.string().describe("Required. ISO 8601 date-time WITH offset, e.g. 2026-12-09T09:30:00-06:00. Drafts without a date do not appear on Sprout's publishing calendar, so every draft gets one."),
    media: z.array(z.object({ media_id: z.string(), media_type: z.enum(["PHOTO", "VIDEO", "DOCUMENT"]) })).optional().describe("From upload_media, in display order"),
    tag_ids: z.array(z.number()).optional().describe("From list_tags"),
    group_id: z.number().optional().describe("Only needed when the profiles share more than one Sprout group"),
    utm_campaign: z.string().regex(/^[A-Za-z0-9._-]+$/).optional().describe("Optional utm_campaign value for links on tracked domains, e.g. v4-2-release"),
    add_utm: z.boolean().optional().describe("Default true: links on the domains in tracking.json get utm_source and utm_medium unless they already carry utm_ parameters. Set false to leave links untouched."),
    dry_run: z.boolean().optional().describe("true = validate and return the payload without sending anything to Sprout"),
  },
}, safe(async ({ profiles: refs, text, scheduled_time, media, tag_ids, group_id, utm_campaign, add_utm, dry_run }) => {
  const [{ profiles, groups }, aliases, tracking] = await Promise.all([sprout.listProfiles(), loadAliases(), loadTracking()]);
  const targets = [...new Map(refs.map((r) => resolveProfile(r, profiles, aliases)).map((p) => [p.customer_profile_id, p])).values()];

  if (!text.trim() && !(media?.length)) throw new Error("A draft needs text or media.");

  let utm_added = [];
  if (add_utm !== false) {
    const nets = [...new Set(targets.map((p) => networkOf(p).key))];
    const first = tagLinks(text, nets[0], tracking, utm_campaign);
    if (first.tagged.length && nets.length > 1) {
      throw new Error(`This text has a tracked link and targets several networks (${nets.join(", ")}). utm_source differs per network, so use one create_draft call per network, or pass add_utm: false.`);
    }
    text = first.text; utm_added = first.tagged;
  }
  const tooLong = targets.map((p) => ({ p, net: networkOf(p) }))
    .filter(({ net }) => net.limit && countChars(text, net) > net.limit)
    .map(({ p, net }) => `${p.name} (${net.key}): ${countChars(text, net)} characters, limit ${net.limit}`);
  if (tooLong.length) throw new Error(`Text is too long for: ${tooLong.join("; ")}. Shorten it, or use a separate call per network.`);

  let shared = groups.map((g) => g.group_id).filter((id) => targets.every((p) => (p.groups || []).includes(id)));
  if (group_id !== undefined) {
    if (!shared.includes(group_id)) throw new Error(`Not every selected profile belongs to group ${group_id}.`);
    shared = [group_id];
  }
  if (shared.length === 0) throw new Error("The selected profiles do not share a Sprout group. Sprout needs one group per post, so split this into separate calls.");
  if (shared.length > 1) throw new Error(`The selected profiles share several groups (${shared.join(", ")}). Pass group_id to choose one.`);

  const payload = {
    group_id: shared[0],
    customer_profile_ids: targets.map((p) => p.customer_profile_id),
    is_draft: true,
    text,
    ...(media?.length ? { media } : {}),
    ...(tag_ids?.length ? { tag_ids } : {}),
    delivery: { scheduled_times: [toUtc(scheduled_time)], type: "SCHEDULED" },
  };
  const summary = {
    targets: targets.map((p) => ({ customer_profile_id: p.customer_profile_id, name: p.name, network: networkOf(p).key, characters: countChars(text, networkOf(p)) })),
    scheduled_utc: payload.delivery.scheduled_times[0],
    final_text: text,
    utm_added,
  };
  if (dry_run) return { dry_run: true, sent_to_sprout: false, ...summary, payload };

  const created = await sprout.createPost(payload);
  const drafts = created.map((d) => ({
    // Sprout returns this ID as a string here but as a number in the profile list.
    customer_profile_id: Number(d.customer_profile_id),
    publishing_post_id: d.internal?.publishing?.publishing_post_id,
    is_draft: d.internal?.publishing?.is_draft,
    post_type: d.post_type,
  }));
  // Sprout silently drops a profile whose network cannot take the attached media.
  const got = new Set(drafts.map((d) => d.customer_profile_id));
  const dropped = targets.filter((p) => !got.has(p.customer_profile_id)).map((p) => `${p.name} (${networkOf(p).key})`);
  return {
    created: drafts.length,
    ...summary,
    drafts,
    ...(dropped.length ? { WARNING: `Sprout created NO draft for: ${dropped.join(", ")}. This usually means the attached media is not supported on that network. Tell the user.` } : {}),
    next_step: "These are drafts on Sprout's publishing calendar at the scheduled time. Someone must approve them in Sprout before they can publish.",
  };
}));

server.registerTool("get_draft", {
  description: "Read back a post created by create_draft, by publishing_post_id. Note: Sprout reports delivery_status PENDING here even after the post is published.",
  inputSchema: { publishing_post_id: z.union([z.string(), z.number()]) },
  annotations: { readOnlyHint: true },
}, safe(async ({ publishing_post_id }) => (await sprout.getPost(String(publishing_post_id))).map((d) => ({
  customer_profile_id: d.customer_profile_id,
  post_type: d.post_type,
  ...d.internal?.publishing,
}))));

if (process.argv.includes("--check")) {
  // Setup check for humans: node src/server.mjs --check
  try {
    const [{ profiles, groups }, aliases] = await Promise.all([sprout.listProfiles(), loadAliases()]);
    console.log(`Connected to Sprout customer ${await sprout.customerId()}: ${profiles.length} profiles, ${groups.length} groups.\n`);
    for (const p of profiles.map((p) => describe(p, groups, aliases))) {
      console.log(`${String(p.customer_profile_id).padEnd(10)} ${p.network.padEnd(10)} ${p.name}${p.aliases.length ? `  [alias: ${p.aliases.join(", ")}]` : ""}`);
    }
  } catch (e) { console.error(e.message); process.exit(1); }
} else {
  await server.connect(new StdioServerTransport());
}
