// Adds this server to the Claude desktop app's config file, keeping everything already in it.
import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const serverPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "server.mjs");
const dir = process.env.CLAUDE_CONFIG_DIR_OVERRIDE || (process.platform === "darwin"
  ? path.join(os.homedir(), "Library", "Application Support", "Claude")
  : process.platform === "win32"
    ? path.join(process.env.APPDATA || "", "Claude")
    : path.join(os.homedir(), ".config", "Claude"));
const file = path.join(dir, "claude_desktop_config.json");

let config = {};
if (existsSync(file)) {
  const raw = readFileSync(file, "utf8");
  if (raw.trim()) {
    try { config = JSON.parse(raw); }
    catch (e) { console.error(`${file} is not valid JSON, so nothing was changed.\n${e.message}`); process.exit(1); }
  }
  copyFileSync(file, `${file}.backup`);
  console.log(`Backed up the existing config to ${file}.backup`);
} else {
  mkdirSync(dir, { recursive: true });
}

config.mcpServers = { ...(config.mcpServers || {}), "sprout-social": { command: process.execPath, args: [serverPath] } };
writeFileSync(file, JSON.stringify(config, null, 2) + "\n");
console.log(`Added "sprout-social" to ${file}\n  node:   ${process.execPath}\n  server: ${serverPath}\n\nQuit the Claude desktop app completely and reopen it.`);
