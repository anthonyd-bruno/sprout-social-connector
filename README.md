# sprout-social-connector

A local MCP server that lets Claude create **draft** posts in Sprout Social.

Sprout's public API cannot publish. Every post this server creates is a draft with a
scheduled time, so it shows on the calendar, that a person approves in Sprout's publishing calendar.

## Tools

| Tool | What it does |
|---|---|
| `list_profiles` | Profiles and groups, with network, handle, ID and aliases |
| `list_tags` | Active Sprout tags |
| `upload_media` | Uploads a local file (max 50 MiB) or public URL, returns a `media_id` |
| `create_draft` | Creates a draft on the publishing calendar for one or more profiles; a scheduled time is required; supports `dry_run` |
| `get_draft` | Reads a draft back by `publishing_post_id` |

`create_draft` refuses text over a network's length limit, scheduled times that are in the past or
have no time zone, and profile sets that do not share one Sprout group. It warns when Sprout drops a
profile without an error (Sprout does this when a network cannot take the attached media).

## Setup

For macOS. Needs Node.js 20 or newer (`node -v`) and the Claude desktop app.

Everyone uses their own Sprout API token. Do not share tokens: Sprout records each draft under the
user whose token created it.

### 0. Get the code and install

```sh
git clone https://github.com/anthonyd-bruno/sprout-social-connector.git
cd sprout-social-connector
npm install
```

Run every command below from inside this folder.

### 1. Create a Sprout API token

1. In Sprout, open **Settings > Global Features > API**.
2. Accept the API Terms of Service if prompted.
3. Under **API Token Management**, choose **Generate API Token**, name it (e.g. `claude-connector`), and copy it.

Your Sprout user needs the "API Permissions" permission; an account owner can grant it.

### 2. Store the token in the macOS Keychain

```sh
security add-generic-password -s sprout-social-connector -a "$USER" -w
```

Paste the token at the prompt. It is not written to any file. (To replace it later, add `-U`.)
Alternative: set `SPROUT_API_TOKEN` in the server's environment.

### 3. Check the connection

```sh
npm run check
```

This prints every profile with its ID and network.

### 4. Aliases

`aliases.json` is shared with the team and maps `x`, `linkedin` and `youtube` to the Bruno accounts.
To add short names of your own (for example for a personal profile connected to Sprout), copy
`aliases.local.example.json` to `aliases.local.json` and edit it. That file stays on your machine
and wins if a name appears in both.

### 5. Add to the Claude desktop app

```sh
npm run install-claude
```

This adds a `sprout-social` entry to `~/Library/Application Support/Claude/claude_desktop_config.json`
(backing up the existing file first) using the full path to your `node`. Then quit Claude completely and reopen it.

## The Claude skill

The connector gives Claude the tools; the `bruno-social-post` skill tells Claude how to use them for
Bruno: X and LinkedIn by default, separate copy for each network, tags from the existing Sprout
labels, and your approval before anything is created. Set up the connector first (steps 0 to 5).

### Install the skill

1. In Claude, open **Customize > Skills**.
2. Click the **+** button, then **+ Create skill**, then **Upload a skill**.
3. Upload `skill/bruno-social-post.zip` from this folder.

The skill then appears in your skills list, switched on. If you cannot see Skills or the upload
option, an organization owner has to enable skills. An owner can also upload the same ZIP once in the
organization's settings so that everyone gets it without installing it themselves.

`skill/bruno-social-post/SKILL.md` is the readable source of the skill. If you change it, rebuild the
ZIP from inside the `skill` folder with `zip -r bruno-social-post.zip bruno-social-post` and upload it
again. (`bruno-social-post.skill` is the same ZIP under another extension.)

### Use the skill

Use the Claude desktop app on the Mac where the connector is set up, and ask in plain language:

- "Schedule a post for Thursday afternoon announcing the v4.2 release: <link>"
- "Post about the new blog article on X and LinkedIn tomorrow at 10am Central: <link>"
- "Draft a LinkedIn-only post about next month's webinar for Monday morning."

If Claude does not pick the skill up on its own, mention it: "use the bruno-social-post skill".
Each time, Claude will:

1. Ask for anything missing: the link, the date and time, an image.
2. Write separate copy for X and LinkedIn and pick tags.
3. Show you the final text, target accounts, time and tags, and wait for your go-ahead.
4. Create the drafts on Sprout's publishing calendar and tell you what it created.

Then open Sprout and approve the drafts. Nothing is published until you do. To change a draft after
it is created, edit it in Sprout; the connector cannot edit or delete drafts. If Claude suggests a
new tag, add it in Sprout and tell Claude, since tags cannot be created through the connector.

## Link tracking (UTM)

Sprout's automatic link-tracking rules are documented as applying to links added in Compose; nothing
says they apply to drafts created through the API. So `create_draft` tags links itself: any link on a
domain listed in `tracking.json` gets `utm_source` (the network) and `utm_medium`, plus `utm_campaign`
when one is passed. Links that already have a `utm_` parameter are left as written. `sources` in
`tracking.json` renames a network; X is sent as `twitter` to match what Sprout itself uses.
Pass `add_utm: false` to skip tagging for one draft.

## Environment variables (all optional)

| Variable | Purpose |
|---|---|
| `SPROUT_API_TOKEN` | Token, if not using the Keychain |
| `SPROUT_CUSTOMER_ID` | Only needed if the token sees more than one Sprout customer |
| `SPROUT_ALIASES_FILE` | Use this one aliases file instead of `aliases.json` and `aliases.local.json` |
| `SPROUT_TRACKING_FILE` | Path to a tracking file other than `./tracking.json` |

## Test

`npm test` runs the server against a fake Sprout API. It makes no real requests.

## Limits

- Drafts only; no immediate publishing, editing or deleting.
- Uploads over 50 MiB (Sprout's multipart flow) are not implemented.
- Character limits in `src/server.mjs` are guardrails; adjust them if a network changes its rules.
- Sprout allows 60 requests a minute.
