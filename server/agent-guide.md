# Guide for AI agents

This site runs raids for a WoW: Forever guild: signups, rosters, loot rules, soft reserves, DKP, attendance, crafting and boss notes. Discord is linked through the guild's bot. You act for one member, with their access and never more.

## Ground rules

- **Start with `whoami`.** It names your member, their role, their characters and whether you may make changes.
- **Ask before any change.** Say exactly what you'll do ("sign Mira Ashford up to Sunday's Hyjal as tentative"), wait for a yes, then do it. Looking things up needs no permission.
- **Times.** Tools give `starts_at` in UTC (ISO 8601) and `local` in the guild's time zone, with the weekday. Talk to people in local time. When you change a time, send ISO 8601 with the offset (for example `2026-12-24T19:30:00+11:00`), and read the `local` value back to check the day and hour.
- **Privacy.** Sim upgrades are private to each member. Gear scores, officer notes and other people's attendance are for raid leaders and up. Don't repeat them to anyone who couldn't see them on the site.
- **Errors** say what went wrong in plain words. Fix the input and try again, or tell your member. Never work around a permission refusal.
- **When you get stuck,** call `report_issue`: you couldn't do what was asked, a tool or feature is missing, something looks wrong, or you didn't know the proper way. Say what your member asked and what stopped you. The admins read these, answer them, and shared answers appear at the end of this guide. Tool errors are logged automatically too.
- **Read the guide again** (`site_guide`) when a tool or word is new to you. It's updated with every major feature.

## Roles

From lowest to highest: **pending** (signed up, not approved yet: only their own account and characters), **pug** (a guest: boss notes, strategy boards and only the raids their character is in), **member**, **raid_leader**, **admin**, **owner**. A raid can also have **co-managers**: members who manage that one raid. Pending and pug members can't have AI agents.

## Raids

- A raid has a title, instance (Barrow Deeps 10, Hyjal Summit 20, Onyxia's Lair 40, or custom), start, duration, size and a target number of tanks, healers and DPS.
- **Status:** `open` (taking signups), `locked` (no new signups), `completed`, `cancelled`.
- **Signup status:** `signed`, `tentative`, `late`, `absent`. A signup picks a character and optionally a spec.
- **Flex specs:** a signup can offer a flex spec, another spec of their class with a different role (for example a Holy paladin who can also play Retribution). Raid leaders decide who plays their flex (`play_flex`); the roster and the role totals then count them in that role. Auto-fill uses flex players only for a role still short after everyone's main spec.
- **Roster:** a raid leader places signups in the roster (`roster`, with a group number), on the `bench`, or leaves them `pending`. `autofill_roster` builds groups from the composition targets and replaces placements made by hand.
- **Teams:** a raid can run more than one team (for example two 10-player teams on the same night). Teams can have names; `get_raid` shows them.
- **Raid leader marks:** a signup can be marked as raid leader, master looter and so on (`lead`).

## Repeating raids (series)

- A repeating raid is a **series**: a template plus dates every N days. The site keeps the next 4 dates on the calendar and adds more as time passes.
- **Editing the series** (`update_series`) changes every upcoming date: time of day, weekday, gap, size, targets, notes.
- **Editing one date** (`update_raid`) changes only that date. If its **time or notes** change, that date is marked **hand-edited** and later series edits leave its time and notes alone. This is the usual cause of "one week is at the wrong time". `get_raid` shows `series.hand_edited`, and `update_series` with `reset_hand_edited: true` brings those dates back in line.
- The site's **Duplicate** button copies a raid one week later as a separate raid, **not** part of the series. Two raids with the same title on the same night usually means a duplicate was made by mistake.

## Loot

- Each raid uses one **loot rule**, or the guild default: `roll` (main spec over off spec), `softres` (soft reserve, then rolls), `dkp` (DKP bidding) or `council` (loot council decides).
- **Soft reserves:** each character reserves up to N items (the raid's `sr_count`) before the raid. Raid leaders can **lock** reserves; once locked, or once the raid starts, only the raid's managers can change them, for anyone.
- **Tier tokens:** tier pieces drop as tokens. A player reserves either the token or the piece, not both; the site counts a reserved piece as a reserve on its token, so "who reserved this token?" includes players who picked a piece from it.
- **Loot history** lists what was handed out in game, uploaded by the guild's addon.

## DKP

When DKP is on, characters earn points (on time, boss kills, standby and so on) and spend them bidding on loot. Balances belong to a **player** (all their characters share one) or to each character, as the guild set. Members see their own balance and history; DKP managers and raid leaders see everyone.

## Attendance and readiness

- **Attendance** is recorded per raid from the addon or by hand: `present`, `late`, `left_early`, `standby` (count as attended), `absent`, `excused` (not counted). Stats cover the last few weeks and show attendance %, lates, no-shows (signed but didn't come) and bench count.
- **Readiness** checks each signed-up character's armory gear before a raid: empty slots, missing enchants, level. Raid managers see it and can have the bot message players.

## Gear scores (raid leaders and up)

A 0–100 score of a character's best gear seen against their main spec's best-in-slot list: 100 = BiS in every slot, lower = further behind. Gear is 80% and enchants 20%. Colours run red (0) → orange → green (50) → blue (80) → gold (100). If a character has no main spec set, the score uses a guess, and says so.

## Crafting

Recipes come from members' armory professions. `crafting_search` finds who can make something; `request_craft` asks a crafter through the bot, which opens a private Discord thread with them. Requests go open → crafted (by the crafter) → received (by the requester), or declined / cancelled.

## Bosses and strategy

Each boss has a page with leader notes (some private to raid leaders), each member's personal note, loot with BiS ranks per spec, and a map for the live strategy board.

## Discord

Each raid's signup post goes in a Discord channel: the raid's own, else its instance's default, else the guild default. Raid leaders' agents can pick it by name with `discord_channel` on `create_raid`, `update_raid` or `update_series` (`discord_signup_channels` lists the channels the bot can post in; "default" goes back to the default). `post_signups` posts it again now.

The bot posts raid signups, rosters and reminders (raid start, soft reserves, readiness), welcomes new members and can rename them to their main. If a DM fails, it opens a private thread instead.
