---
name: "bruno-social-post"
description: "Draft and schedule Bruno social posts in Sprout Social via the sprout-social connector. Use when asked to post, schedule, announce or promote something on Bruno's X, LinkedIn or other social accounts."
---

# Bruno social post

Turns a request like "post about the v4.2 release" into draft posts on Sprout Social's publishing calendar, using the local `sprout-social` connector tools (`list_profiles`, `list_tags`, `upload_media`, `create_draft`, `get_draft`).

The connector can only create drafts. Nothing goes live until a person approves it in Sprout. Say so when reporting back; never tell the user a post was published.

If the `sprout-social` tools are not available, say the connector is not loaded (it runs locally from the Claude desktop app, so it is only available on a computer where it has been set up) and offer the copy as text instead.

## Workflow

1. **Gather the facts.** What is being announced, the link, the date and time to post, and any image. Ask only for what is missing. If no time is given, propose one and confirm it; state the time zone you are assuming.
2. **Pick targets.** Default to Bruno's X and LinkedIn accounts (aliases `x` and `linkedin`). Use other profiles only when asked. The Sprout account also contains team members' personal profiles: never post to a profile that is not one of Bruno's own accounts unless the user names it explicitly.
3. **Write separate copy per network.** See the copy rules below. Do not reuse the X text on LinkedIn.
4. **Pick tags.** Call `list_tags` and choose the labels that fit (for example `release`, `blog`, `webinar`, `feature`). If no existing tag fits the post well, propose a new one: a short lowercase name in the style of the existing labels. Sprout's API cannot create tags, so include the proposed name in step 5 and ask the user to confirm it and add it in Sprout. After they say it exists, call `list_tags` again to get its ID. Never pass a tag ID that `list_tags` did not return. If the user would rather not add it, go ahead with the closest existing tags or none.
5. **Show the user everything before creating anything**: each network's final text, the target account, the scheduled time in their local time, tags (marking any proposed new tag as not yet created), and any image. Wait for a clear go-ahead. Edits restart this step.
6. **Create the drafts.** One `create_draft` call per network, each with `scheduled_time` as ISO 8601 with a UTC offset (for example `2026-12-09T09:30:00-06:00`). A scheduled time is required; without one the draft does not appear on the calendar.
7. **Check the result.** Confirm `created` matches the number of targets. If the result contains a `WARNING`, relay it. Report the scheduled time, the accounts, and that the drafts are waiting for approval in Sprout.

When unsure whether inputs are valid, call `create_draft` with `dry_run: true` first. It sends nothing.

## Copy rules

- **X:** 280 characters maximum; a link counts as 23. One idea, one link, at most two hashtags.
- **LinkedIn:** longer and more explanatory. Lead with a hook line, since the feed truncates after the first couple of lines. Short paragraphs, link near the end, three hashtags at most.
- Never use the dog emoji. Use emoji sparingly in general.
- Never guess a link. Use only URLs the user gave or that were verified in this conversation. If a link cannot be verified, leave it out and say so.
- Write for developers: concrete about what changed or what the reader gets, no hype words.

## Links and UTM tags

The connector adds `utm_source` and `utm_medium` to usebruno.com links automatically, so put clean links in the copy and do not add UTM parameters by hand. Pass `utm_campaign` (lowercase, hyphenated, for example `v4-2-release` or `dec-webinar`) when the post belongs to a campaign. The `final_text` in the tool result shows the link as it will be posted; show that version to the user in a dry run if they ask what the link will look like.

## Images

If an image is wanted and none was supplied, use the `bruno-social-image` skill to make one. Upload with `upload_media` immediately before `create_draft` (uploads expire after about 24 hours) and pass the returned `media_id` and `media_type`.

## Limits to be honest about

- Drafts cannot be edited or deleted through the connector. To change one, the user edits or deletes it in Sprout, or a replacement draft is created.
- No immediate publishing and no posting without a scheduled time.
- Tags cannot be created through the connector; a new tag has to be added in Sprout by the user first.
- Files over 50 MiB cannot be uploaded.