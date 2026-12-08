// Offline smoke test: runs the MCP server against a fake Sprout API. No real requests are made.
import http from "node:http";
import assert from "node:assert/strict";
import { writeFileSync, mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const profiles = [
  { customer_profile_id: 101, network_type: "twitter", name: "Bruno", native_name: "use_bruno", groups: [1] },
  { customer_profile_id: 102, network_type: "linkedin_company", name: "Bruno", native_name: "usebruno", groups: [1] },
  { customer_profile_id: 103, network_type: "fb_instagram_account", name: "Bruno IG", native_name: "usebruno", groups: [1] },
  { customer_profile_id: 104, network_type: "linkedin_company", name: "Other Co", native_name: "other", groups: [2] },
];
const posts = [];
const fake = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const send = (code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
    if (req.headers.authorization !== "Bearer test-token") return send(401, { error: "bad token" });
    if (req.url === "/v1/metadata/client") return send(200, { data: [{ customer_id: 9, name: "Bruno" }] });
    if (req.url === "/v1/9/metadata/customer") return send(200, { data: profiles });
    if (req.url === "/v1/9/metadata/customer/groups") return send(200, { data: [{ group_id: 1, name: "Bruno" }, { group_id: 2, name: "Other" }] });
    if (req.url === "/v1/9/metadata/customer/tags") return send(200, { data: [{ tag_id: 5, text: "Release", type: "CAMPAIGN", active: true }, { tag_id: 6, text: "Old", type: "LABEL", active: false }] });
    if (req.url === "/v1/9/media/" && req.method === "POST") return send(200, { data: [{ media_id: "m-1", expiration_time: "2030-01-01T00:00:00Z" }] });
    if (req.url === "/v1/9/publishing/posts" && req.method === "POST") {
      const p = JSON.parse(body); posts.push(p);
      // Mimic Sprout silently dropping Instagram when asked to.
      const ids = p.customer_profile_ids.filter((id) => !(p.text.includes("DROP") && id === 103));
      return send(200, { data: ids.map((id, i) => ({ customer_profile_id: String(id), post_type: "POST", internal: { publishing: { publishing_post_id: 7000 + i, is_draft: p.is_draft, text: p.text } } })) });
    }
    send(404, { error: "not found" });
  });
});
await new Promise((r) => fake.listen(0, "127.0.0.1", r));

const dir = mkdtempSync(path.join(os.tmpdir(), "sprout-"));
const aliasFile = path.join(dir, "aliases.json");
writeFileSync(aliasFile, JSON.stringify({ main: 102 }));
const trackFile = path.join(dir, "tracking.json");
writeFileSync(trackFile, JSON.stringify({ domains: ["usebruno.com"], medium: "social", sources: { x: "twitter" } }));
const img = path.join(dir, "card.png");
writeFileSync(img, Buffer.from("fake"));

const client = new Client({ name: "smoke", version: "0" });
await client.connect(new StdioClientTransport({
  command: process.execPath,
  args: [path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "server.mjs")],
  env: { ...process.env, SPROUT_API_TOKEN: "test-token", SPROUT_API_BASE: `http://127.0.0.1:${fake.address().port}`, SPROUT_ALIASES_FILE: aliasFile, SPROUT_TRACKING_FILE: trackFile },
}));
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const text = r.content[0].text;
  return r.isError ? { error: text } : JSON.parse(text);
};
const future = new Date(Date.now() + 86400000).toISOString().replace(/\.\d{3}Z$/, "-06:00");

assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), ["create_draft", "get_draft", "list_profiles", "list_tags", "upload_media"]);

const lp = await call("list_profiles");
assert.equal(lp.profiles.length, 4);
assert.equal(lp.profiles.find((p) => p.customer_profile_id === 103).network, "instagram");
assert.deepEqual(lp.profiles.find((p) => p.customer_profile_id === 102).aliases, ["main"]);
assert.equal((await call("list_tags")).length, 1);
assert.deepEqual(await call("upload_media", { path: img }), { media_id: "m-1", expiration_time: "2030-01-01T00:00:00Z", media_type: "PHOTO" });

// dry run sends nothing
const dry = await call("create_draft", { profiles: ["x", "main"], text: "Hello", scheduled_time: future, dry_run: true });
assert.equal(dry.sent_to_sprout, false); assert.equal(posts.length, 0);
assert.deepEqual(dry.payload.customer_profile_ids, [101, 102]);
assert.equal(dry.payload.is_draft, true); assert.equal(dry.payload.group_id, 1);
assert.match(dry.payload.delivery.scheduled_times[0], /^\d{4}-\d\d-\d\dT\d\d:\d\d:00Z$/);

// guard rails
assert.match((await call("create_draft", { scheduled_time: future, profiles: ["x"], text: "a".repeat(281) })).error, /too long/);
assert.equal((await call("create_draft", { scheduled_time: future, profiles: ["x"], text: "a".repeat(250) + " https://example.com/" + "b".repeat(80), dry_run: true })).targets[0].characters, 274);
assert.match((await call("create_draft", { scheduled_time: future, profiles: ["linkedin"], text: "hi" })).error, /matches 2 profiles/);
assert.match((await call("create_draft", { scheduled_time: future, profiles: [101, 104], text: "hi" })).error, /do not share/);
assert.match((await call("create_draft", { profiles: ["x"], text: "hi", scheduled_time: "2030-01-01T09:00:00" })).error, /no time zone/);
assert.match((await call("create_draft", { profiles: ["x"], text: "hi", scheduled_time: "2020-01-01T09:00:00Z" })).error, /future/);
assert.match((await call("create_draft", { scheduled_time: future, profiles: ["mastodon"], text: "hi" })).error, /No Sprout profile/);
assert.equal(posts.length, 0);

// a draft with no date is refused before anything is sent
const undated = await client.callTool({ name: "create_draft", arguments: { profiles: ["x"], text: "hi" } }).catch((e) => ({ isError: true, content: [{ text: e.message }] }));
assert.equal(undated.isError, true); assert.match(undated.content[0].text, /scheduled_time/); assert.equal(posts.length, 0);

// UTM tagging
const utm = await call("create_draft", { scheduled_time: future, profiles: ["x"], text: "Read https://blog.usebruno.com/post. Also https://example.com/a and https://usebruno.com/x?utm_source=keep", utm_campaign: "v4", dry_run: true });
assert.equal(utm.final_text, "Read https://blog.usebruno.com/post?utm_source=twitter&utm_medium=social&utm_campaign=v4. Also https://example.com/a and https://usebruno.com/x?utm_source=keep");
assert.equal(utm.payload.text, utm.final_text); assert.equal(utm.utm_added.length, 1);
assert.match((await call("create_draft", { scheduled_time: future, profiles: ["main"], text: "https://usebruno.com/docs?a=1", dry_run: true })).final_text, /^https:\/\/usebruno\.com\/docs\?a=1&utm_source=linkedin&utm_medium=social$/);
assert.equal((await call("create_draft", { scheduled_time: future, profiles: ["x"], text: "https://usebruno.com/docs", add_utm: false, dry_run: true })).final_text, "https://usebruno.com/docs");
assert.match((await call("create_draft", { scheduled_time: future, profiles: ["x", "main"], text: "https://usebruno.com/docs", dry_run: true })).error, /one create_draft call per network/);
assert.equal(posts.length, 0);

// real create, and the silent-drop warning
const made = await call("create_draft", { scheduled_time: future, profiles: ["x", "main"], text: "Hello", tag_ids: [5] });
assert.equal(made.created, 2); assert.equal(made.WARNING, undefined); assert.equal(posts[0].is_draft, true); assert.equal(posts[0].delivery.type, "SCHEDULED");
const drop = await call("create_draft", { scheduled_time: future, profiles: ["x", "instagram"], text: "DROP", media: [{ media_id: "m-1", media_type: "DOCUMENT" }] });
assert.equal(drop.created, 1); assert.match(drop.WARNING, /Bruno IG/);

await client.close(); fake.close();
console.log("All smoke tests passed.");
