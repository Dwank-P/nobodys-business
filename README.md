# Nobody's Business: WoW Forever raid roster manager

A self-hosted raid roster site for **World of Warcraft: Forever**, running in Docker. Schedule raids, take signups from the website or Discord, build 40-man rosters with drag-and-drop, and keep every character's class, spec and armory link in one place.

## Features

- **Raid calendar** with instance banners, composition targets (tanks, healers, DPS), weekly repeats, signup cut-off times and lock/cancel/complete states.
- **Welcome DMs and raid notifications**: the bot can greet people who join the Discord server (your message), ask for their main character, look it up on the armory and link it once they confirm, even before they use the site, and optionally set their server nickname to it. Nicknames follow each member's main: they are set when a main is added or changed (on the site, with `/character add` or from the welcome DM), when someone already on the site joins the server, and for everyone at once with **Rename everyone now**; if Discord refuses, the reason is shown (missing Manage Nicknames, the bot's role being below theirs, or the server owner, whom bots can never rename). If someone's DMs are closed, the bot's messages to them (the welcome, reminders, soft reserve nudges) go to a private thread with just them, in a channel you pick, instead of anywhere public. People who sign up for a repeating raid can ask for a DM when the next one opens. `/help` lists the bot's commands. All of this is under Admin → Discord → New members & notifications. Welcome DMs need **Server Members Intent** switched on in the Discord Developer Portal (Bot → Privileged Gateway Intents); nicknames need Manage Nicknames.
- **Combat log reminders**: in the addon's Options (Import tab), the combat log can switch itself on when you enter a raid instance with a raid group (with advanced logging, for Warcraft Logs) and off when you leave. A small warning you can drag anywhere appears while you're in a raid group with the combat log off, with a Turn on button.
- **Loot rules per raid**: each raid (or repeating series) uses rolls (main spec over off spec), soft reserve then rolls, loot council, or DKP; the guild default is in Guild admin → Settings. The rules show on the raid page and the Discord post. Soft reserves are picked on the site or with the post's Soft reserve button, and close when the raid starts. In game, whoever hands out loot shift-clicks the item into the addon's Loot box:
  - **Rolls**: the addon reads `/roll` (main spec) and `/roll 99` (off spec) from chat; the highest main-spec roll wins.
  - **Soft reserve**: a reserved item goes to whoever reserved it, and only they roll if several did. Anything else is rolled for.
  - **Loot council**: raiders press Need, Greed or Pass, or whisper it. Council members get a window with each candidate's sim upgrade and vote, and the loot master gives it out.
  - **Loot panel**: when the raid leader, master looter or a site raid leader opens a boss, the items of the chosen rarity or better (Epic by default; Import → Options) are listed with a Hand out button each, then marked with who got them. No shift-clicking needed.
  - Item tooltips can show everyone's upgrades, or only those of players in your current group (handy when several teams raid).
  - Everyone's loot window shows what the item is worth to them. Wins go into the upload for the site's loot history and each member's history.
- **Member history and officer notes**: raid leaders and up can open any member from Members to see their characters (class, spec, level, item level and armory links), attendance, DKP and a timeline of raids attended, lates, no-shows, bench, loot won, points and rank changes, and keep private dated notes about them (the member can't see these).
- **Soft reserve status**: on soft reserve raids, a shirt after each name on the Discord signup post and the raid page shows who has picked their reserves (green all, yellow some, red none), and the raid page lists who still needs to. The bot can DM those people a reminder a set time before the raid, with a Soft reserve button (Admin → Discord for the default; each raid can change it).
- **Tier tokens**: bosses drop Corrupted tokens (Warden, Sentinel, Harbinger) rather than finished tier pieces, so the site works out which token each class piece comes from. Members soft reserve either the token or their piece, not both, and either way they're in the roll when the token drops: the site, the Discord post and the addon all list them under the token. Boss pages show the tokens, and on a raid's Raid night tab each item lists who soft reserved it. The addon (0.4.0 and later) shows tokens' reservers and their pieces' upgrades in tooltips and roll announcements.
- **Soft reserve picker**: shows item icons and starts from what's on a BiS list for the player's class, with a box to show everything; searching looks through all items.
- **Locking soft reserves**: raid managers can change anyone's reserves from the raid page, and lock reserves so only they can change them (members, the site and Discord then see them as locked).
- **Pug accounts**: a Pug role for people outside the guild. Pugs see only the raids their character is in (status and soft reserves there), boss pages and strategy boards; everything else is closed to them on the server. Set it on the Members page, when approving, or from a Discord role.
- **Pending accounts**: until an officer approves them, new accounts only see a welcome page and their own characters (to add or claim them); the server refuses everything else.
- **Gear scores** (raid leaders and above): every armory check records the gear a character wears (characters are re-checked on a schedule set in Admin → Game data, hourly by default, or with Check everyone now; the item/loot data and BiS lists refresh on their own adjustable schedules, hourly and every 3 hours by default), and their best gear for each spec is the highest-ranked item seen per slot on wowtbc.gg's BiS list, so another set (PvP, or a druid's other spec) doesn't hide it. That best gear is what upgrade sims use. A 0-100 score (red, through green at 50 and blue, to gold) shows next to characters: items equal to the slot's best (ties included, measured from the highest-rated entry) score 100 per slot, each 1% behind costs 25 points (adjustable), items not on the list 0; lists wowtbc.gg doesn't sim (healers) rank by place instead, each place down counting as 0.5% behind; weapons with no known hand type count as two-handers unless the character uses an off hand; enchants matching the list's count for 20%. Click it for the slot-by-slot breakdown.
- **Item tooltips**: item names across the site (boss loot, soft reserves, DKP) show Wowhead's WoW: Forever tooltip on hover.
- **Flex specs**: a signup can offer a flex spec, another role the player can also play (on the site or from the Discord signup buttons). Raid leaders see it on the roster and switch someone to their flex in one click; the roster and role totals count them in the role they play, and Auto-fill uses flex players only for a role still short after main specs.
- **Armory links on rosters**: click a character's name in a raid's roster or signups list to open their armory page.
- **Calendars**: each member can turn on a private calendar link on their profile (raids they're signed up for, or every raid) to subscribe to in Google, Apple or Outlook. Only a hash of the link is stored, and making a new link or turning it off stops the old one. The addon's Import tab lists the next four weeks of raids with an Add button for the in-game calendar (the game needs a click for each event).
- **Raid reminders**: the bot DMs everyone signed up a set time before the raid, with buttons to say they're running late or can't make it (which updates their signup). The default time is under Admin → Discord; each raid, and each repeating series, can set its own or turn it off.
- **Readiness check**: before a raid, every signed-up character is checked on the armory for empty gear slots, missing enchants (cloak, chest, wrists, hands, feet, weapon, shield, and optionally head, legs and shoulders) and level. Raid managers see the results on the raid's Readiness tab and can have the bot DM a player (or everyone with problems). The bot can also do it automatically a set number of hours before the raid. In the addon, raid leaders see a warning next to those players on the Roster tab and can right-click to whisper them the list.
- **Private upgrades and loot priority**: each member sees only their own sim upgrades, on the site and in the addon, unless an admin lets them see everyone's (by role, by approving them, or by putting them on the loot council). When a raid leader shares the raid string in game, every raider's addon asks them for its own upgrades, and only those are sent. The addon's bid window shows what an item is worth to you ("+1.4% DPS · BiS"), and the officer's list shows each bidder's upgrade.
- **Attendance**: the addon records who's in the raid (and on standby) every minute once the raid leader presses Start raid, with or without DKP. The upload goes on the raid's Attendance tab, where people can also be set by hand (present, late, left early, standby, absent, excused). Members shows each member's attendance %, lates, early leaves, no-shows (signed up but not there) and times benched over the last few weeks; members see their own on their profile. Late and early thresholds are in Guild admin → Settings.
- **Backups**: a daily backup of the database and uploaded images, to a folder you choose with `BACKUP_PATH` in the Docker stack. Old backups are cleared after a number of days you set. The owner can back up now, download any backup, and restore one (or an uploaded file) from Guild admin → Backups.
- **DKP** with an append-only ledger: on-time (counted from an early window), boss, time-in-raid and raid-end points, standby share, open / second-price / static auctions, zero-sum, off-spec bids, minimum bid and steps, anti-snipe, ties, negative limits, caps, alts sharing a balance, and scheduled decay with a floor. Rules are set on the site and sent to the companion addon, which runs points and auctions in the raid and syncs them over guild addon messages. Visibility by role: members can be limited to their own points. `/dkp` in Discord shows your balance.
- **Pugs from the armory**: in a raid's *Add a character* window, typing a full name or pasting an armory link that matches nobody on the site looks up anyone on the Forever armory, in the guild or not, and adds them to the raid without a site account. Pugs carry a PUG tag on the roster and are hidden from the guild roster unless you tick *Show pugs*. Guildmates who aren't on the site yet aren't tagged. If a pug joins the site and adds that character, it becomes theirs.
- **Site tour**: new members get a quick, skippable walkthrough of the tools that ends at adding their character. When features are added, existing members see a short *What's new* covering only what changed since they last looked. Replay it from the profile page.
- **Drag-and-drop roster builder**: groups of 5, bench, swap players, **Suggest roster** (a preview of teams and groups from your composition targets, attendance, bench rotation and class buffs, with the reason each benched player sits out), and export as a Discord post, `/inv` macro or CSV.
- **Signups**: signed, tentative, late or absent, with spec choice per raid and notes for the raid leader. Pages refresh live when people sign up from Discord.
- **Characters and specs**: main and off spec per character, main/alt flags, guild roster with class and role filters. Admins can edit classes, specs, roles and colours to match Forever.
- **Armory links** for every character (`worldofwarcraft.blizzard.com/.../forever/{region}/armory/character/{name}-{surname}`). Type "Firstname Surname" or paste an armory link to look a character up. With Battle.net API keys, class, spec, level, race, guild, item level and portrait fill in automatically.
- **Permission levels**:
  | Role | Can do |
  |---|---|
  | Site Owner | Everything, including granting admin and transferring ownership (the person running the site) |
  | Admin | Members, roles, settings, classes/specs, instances, all raids |
  | Raid Leader | Create and manage every raid, roster and Discord post |
  | Raid co-manager | Any member authorised on a single raid (raid page, Managers tab) |
  | Member | Own characters and signups |
  | Pending | Waiting for approval (when registration is set to "approval") |

  Site roles are about what someone can do on the website. Separately, admins can give anyone a display-only **guild title** (e.g. Guild Master, Officer, Class Lead) on the Members page.
- **Joining is controlled**: by default people who sign up themselves wait as *Pending* until an admin approves them (Members page; the sidebar shows how many are waiting). Admins can create **invite links** that skip approval: expire after 1 day, 7 days, 30 days or never; 1, 5, 25 or unlimited uses; join as Member or Raid Leader; turn off any time. Set *New accounts* to "Invite only" in Admin → Settings to allow invite links only.
- **Sign in with Discord** (or username/password). Accounts the bot created are upgraded on first login and keep their characters.
- **Discord bot**: posts each raid with Sign up / Tentative / Late / Absent buttons, a character + spec picker, and an embed that updates as signups and the roster change. Slash commands: `/signup`, `/raids`, `/character add`, `/character list`, `/armory`, `/link`.
- **Live strategy boards**: a shared boss-room map where you drag boss, add, tank, healer, melee and ranged tokens plus raid markers, and draw with a pen or arrows in 7 colours and 3 widths. Undo (Ctrl+Z), clear drawings, clear all, label tokens with player names. Built-in stylised maps for Onyxia's Lair, Barrow Deeps and Hyjal Summit, and raid leaders can upload real boss room screenshots.
  - Open boards are listed on the dashboard **and on the sign-in page**, so anyone with the link can watch without an account.
  - Watchers press **Ask to draw**; the owner sees the request and clicks Allow (or Deny / Remove later).
  - **Save** a board as a strategy and reopen it live in one click next raid.
- **Raid bosses** (Strategy boards → Manage bosses): every boss gets its own map. Upload or drag in a screenshot of the boss room; boards for that boss open on it. Preloaded with the bosses from the WoWSims Forever database (Onyxia, 6 in Barrow Deeps, 12 in Hyjal Summit), all editable and reorderable.
- **Bosses & loot**: a page per boss with officer notes (shared with everyone, or *leaders only*), private personal notes for every player, and the boss's full loot table. Each item shows spec icons with that spec's rank for it (1 = best in slot, 2 = next best…, hover for how far behind the best it sims), with your own specs highlighted and a "BiS for my specs" filter.
- **Keeps itself up to date** (Admin → Game data): items, bosses and drops come from the WoWSims Forever database on GitHub (checked hourly, refreshed every 12 hours; new bosses are added automatically, deleted ones stay deleted). Drops WoWSims doesn't know yet (newly discovered loot) are added from wowtbc.gg's raid loot tables and from foreverjournal.pro (the Dungeon Journal addon's site, whose loot comes from players' loot windows, so new drops appear there first), along with any bosses only they list and items no other source has yet; bosses that fight together there ("Ravus and Darlissa") become one boss, keeping both creatures' loot, notes and strategies. A few bosses known to have no recorded loot yet are listed anyway. BiS ranks are read daily from wowtbc.gg's ranked (mostly sim-tested) lists for the newest raid tier, falling back to Wowhead's BiS guide tiers. Hovering an item shows Wowhead's tooltip. Each spec's source, item count and any error are shown, and you can pin a different address if a page moves. Set `DATA_SYNC=off` to stop it.
- **One-click armory gear and talents in the sim**: with Blizzard API keys set, the Sims tab and each character's *Sim* button load that character's current armory gear (with enchants) and talents straight into WoWSims; the sim asks once to confirm the import.
- **Sims tab** with [WoWSims Forever](https://github.com/wowsims/forever) (MIT). *Built in* (default) downloads the latest Linux release into the data volume, runs it inside the container, checks for a new release every 6 hours, and shows it to signed-in members inside the site. Each character card gets a **Sim** button that opens the right spec. The release build runs sims on your server's CPU; switch to *Link to wowsims.com* (sims run in each player's browser) or *Off* in Admin → Settings. Set `SIMS=off` to disable it entirely.
- Raids preloaded for WoW: Forever: **Onyxia's Lair (40)**, **Barrow Deeps (10)**, **Hyjal Summit (20)**. Admins can add more in Admin → Raid instances.
- Activity log, dark UI with class colours, works on mobile.


### Crafting
**Crafting** lists who in the guild can make what. Once a day the site reads the professions and known recipes of every
character on the guild's armory roster (plus site characters outside the guild) and makes them searchable: type
"Supreme Power" or "Crusader" to see who knows it and their skill. Characters appear after they log out.

#### Companion addon (WoW Forever)

`addon/NobodysBusiness` is an in-game companion. On the site, open a raid → **Addon**:

- **Prepare upgrades** sims every boss drop of the raid for each rostered player whose spec has it on a BiS list (their armory gear, with and without the item; each player's baseline is simmed once and reused). Tanks are measured in threat, healers get BiS ranks only. It runs in the background on the built-in WoWSims.
- **Addon import string**: the raid, roster (teams, groups, raid leader, assists) and those results in one short string. In game: `/nb` → Import → paste.

In game, the window (move it by the title, resize from the corner, Esc closes) has:

- **Roster**: groups as on the site, who's in your group, online or offline (from the guild list). **Invite team** (forms the raid, skips offline people and lists them), **Arrange groups**, **Promote assists**, **Pass lead**. Click a name to invite one person.
- **Upgrades**: raid loot by boss with who it helps and by how much, search, and "Only mine". Item tooltips anywhere in the game show the same lines.
- **Import**: paste box and options (how invite names are spelled, tooltips, minimap button).

Slash commands: `/nb`, `/nb import`, `/nb upgrades`, `/nb invite`, `/nb arrange`, `/nb reset` (window position), `/nb minimap`.

**String format** (`server/addonexport.js` and `addon/NobodysBusiness/Decode.lua`): varints and a string table, results stored column by column, raw DEFLATE, then 91 printable characters (no `|`, `"` or `\`) at 13 bits per 2 characters. That's about 8% shorter than base64 on top of the compression. An Adler-32 checksum catches a bad paste.

**Releasing**: on GitHub, Actions → **Release addon** → **Run workflow** with a version (e.g. `1.0.0`), or push a tag like `addon-v1.0.0`. The workflow builds the zip, creates a GitHub release, and uploads to CurseForge when the `CF_API_KEY` secret and the project id (`## X-Curse-Project-ID` in the TOC, or a `CF_PROJECT_ID` variable) are set. The game version defaults to `1.60.1` (Forever); override with a `CF_GAME_VERSION` variable. Changes under `addon/` don't rebuild the site image.

### DKP

Rules live under **DKP → Rules** (admins): who manages points, who can see everyone's points (members below that role only see their own, on the site, in their export string and in the addon), how points are earned, auction pricing, prices by slot and per item, decay schedule, and caps.

In game, a DKP manager runs it from the addon's **DKP** tab:

- **Start raid**: from the early window (e.g. 15 minutes before start), anyone in the raid is noted. At the start time, all of them get on-time points, even if they've dropped since. Boss kills and time in the raid then award automatically, and **End raid** gives raid-end points. The site's bench is put on standby, and players can whisper `!standby`. Standby gets its share of every raid award.
- **Auctions**: shift-click an item into the box, then press **Auction**. Raiders with the addon get a bid window; others whisper `!bid 50`, `!bid os 30`, `!bid all`, `!need` (static prices) or `!pass`. Anyone can whisper `!dkp` for their balance.
- **Undo** any change from the log, then **Upload**. On the site, use **DKP → Import from the addon**. Importing is idempotent, so every manager can upload their log. Points recorded for someone not on the site yet count once their character is added.

**Guild sync** (addon messages on the guild channel): a manager's import is shared with the whole guild. Balances and every point change go to everyone allowed to see them, live, with catch-up for anyone who logs in later. Members who can only see their own points ask a manager for their balance. Only DKP managers (listed in the data) are trusted to send data or points; before anything is imported, only the top two guild ranks are trusted.

### First-run setup

The owner lands on **Setup guide** until everything is done (or they hide it). It walks through the site address, the Discord app and bot token, sign in with Discord, inviting the bot, channels, the Blizzard API keys and finding the guild on the armory, with links and live ticks. Blizzard keys can be pasted there instead of set as environment variables (environment wins if both are set).

**Set up channels…** (Setup guide, or Admin → Discord) asks for a layout: a **Crafting** category with a search channel and a requests channel, and a **Sign ups** category with channels you name, each optionally tied to a raid instance, one marked as the default. The bot creates them with the right permissions (optionally visible to one role only) and the site starts using them. Categories and channels with the same names are reused and their permissions fixed. The bot needs Manage Channels and Manage Roles; the invite link asks for them, and opening it again updates an existing bot.

### Recipe search in Discord

`/search <recipe>` (with suggestions) shows what a recipe makes, its reagents and everyone in the guild who knows it, privately to the person asking. Picking a crafter asks for an optional note and sends a request, the same as the Request button on the site. In the recipe search channel the bot pins a how-to and removes everything else people type.

### Crafting requests and stats

- **Request** on a crafter opens a private thread with the crafter and the person asking. Set the channel under Admin → Discord → Crafting requests channel. The bot needs *Create Private Threads* and *Send Messages in Threads* there. Discord doesn't let bots start group DMs, so a thread is used instead, and the same pair always reuses one thread.
- The thread message has **Crafted** (crafter), **Received** (requester), **Decline** and **Cancel request** buttons. A request completes when both sides confirm. If only one side has confirmed, the bot pings the other after a day, then every two days, up to three times. Declined and cancelled requests are closed and get no follow-ups.
- The bell in the top bar shows every request waiting on you (to craft, or to confirm you received it), with the same buttons. **Crafting → Requests** lists all of them. A press on the site or in Discord updates both. **Crafting → Stats** shows completed crafts per crafter, people helped, average time, most-requested recipes and requesters, for 7, 30 or 90 days or all time, with a CSV export (useful for DKP).

## AI agents (optional, off by default)
Members can connect an AI assistant such as Claude or ChatGPT to the site (an MCP connector) from **Profile → AI agents**,
which has step-by-step instructions for both. The connector has no OAuth: the link itself is the key, so in ChatGPT set
Authentication to *No authentication*.
The owner chooses which roles may do this in **Admin → Settings → AI agents** (off by default) and can stop any agent.
An agent never has more access than its member. *Read only* agents can look at raids, members, soft reserves, loot,
DKP, attendance, boss notes, crafting and the armory (raid leaders' agents also see gear scores and readiness; admins'
see site status and logs). *Read and act* agents can also do what their member could: sign up and withdraw, set soft
reserves, and for raid leaders schedule and change raids and repeating raids, lock soft reserves, auto-fill rosters and
post to Discord, all through the site's normal permission checks. Agent changes appear in the activity log as the
member, marked "via AI agent <name>". Each agent gets its own private `https://<site>/mcp/<secret>` link, shown once;
removing the agent stops the link. Installs that leave agents off answer "not found" at `/mcp/...`.

When an agent can't do something or doesn't know how, it reports it (`report_issue`), and tool errors are logged too.
Admins see these in **Guild admin → AI feedback**, can answer them, and answers marked *Share with agents* are added
to the guide every agent reads.

Agents get a guide to the site when they connect ([`server/agent-guide.md`](server/agent-guide.md), also the
`site_guide` tool), and every time comes with the guild's local time (set the **Guild time zone** in Admin → Settings).

### Raid night and gear sims
Each raid has a **Raid night** tab: its bosses in order, each with the officer notes, your own notes, the strategy board
(*Plan on map*) and the loot, matched to the specs in the raid. Raid leaders get a **Sim for raid** button on loot that
someone's spec has on a BiS list. For each of those players the site sims their current armory gear and talents, then
again with the item swapped in (rings, trinkets and one-handers try both slots), on the site's own built-in WoWSims
server, with the same random seed both times. It shows the DPS change and % (threat per second for tanks).

Each spec starts from the setup WoWSims' own sim page uses (rotation, buffs, consumables, fight), captured from
its preset builds (Affliction, Destruction, BM, MM, Arcane, Fire…) into `server/sim-defaults/`. WoWSims Forever only
has gear planners for healers, so healers can't be simmed yet. To refresh the captured setups after a big WoWSims change:
`python3 scripts/capture-sim-requests.py http://localhost:3333 /tmp/simcaps` against a running `wowsimforever`, then
`node scripts/decode-sim-requests.js /tmp/simcaps <version>`.

## Deploy with Portainer (prebuilt image)

Every push to `main` builds `ghcr.io/dwank-p/nobodys-business:latest` (amd64 and arm64) with GitHub Actions.

1. Portainer → **Stacks → Add stack**, name it `nobodys-business`, choose **Web editor** and paste `portainer/docker-compose.yml`.
2. Under **Environment variables**, click **Load variables from .env file** and pick a filled-in copy of `portainer/stack.env` (or add them one by one). Discord isn't configured here; you do that in the site afterwards.
3. **Deploy the stack**. The site listens on port 3000 (change `HOST_PORT` if that's taken).
4. Point `raid.example.com` at it through your reverse proxy with HTTPS (see below).
5. To update later: open the stack → **Pull and redeploy** (tick *Re-pull image*).

## Quick start (build locally)

```bash
cp .env.example .env        # then edit .env
docker compose up -d --build
```

Open http://localhost:3000. The first account you register becomes **Site Owner** (or set `ADMIN_USERNAME` / `ADMIN_PASSWORD` in `.env` to create it on startup).

Data lives in the `raid-data` Docker volume (a single SQLite file). Backups are automatic: see [Backups](#backups).

### Try it with demo data

After creating a raid or two on the site:

```bash
docker compose exec -e SITE=http://localhost:3000 web node scripts/demo-seed.js
```

This adds 38 characters (from fake Discord users) and signs them up, so you can try Suggest roster and drag-and-drop.

## Armory lookups (optional, free)

1. Go to https://develop.battle.net/access/clients and create a client (any redirect URL).
2. Put the ID and secret in `BLIZZARD_CLIENT_ID` and `BLIZZARD_CLIENT_SECRET`.
3. `docker compose up -d`

Lookups use the Forever profile namespace (`profile-forever-us` / `profile-forever-eu`). Forever characters show up on the armory from level 10, after they log out. Without keys, armory links still work; members pick class and spec themselves.

## Discord setup (optional)

Everything is done from the site under **Admin → Discord**. No extra containers or IDs are needed.

1. Open the [Discord Developer Portal](https://discord.com/developers/applications), click **New Application** and name it. (Discord only allows this step by hand.)
2. In your app, open **Bot → Reset Token**, copy the token and paste it into Admin → Discord. The bot connects within a few seconds.
3. Click **Add bot to server**, pick your server and authorise. It only asks for View Channels, Send Messages, Embed Links and Read Message History.
4. Tick which channels raid leaders may use, and pick a default. Set per-raid-type channels under Admin → Raid instances, or pick one per raid when editing it.

**Sign in with Discord** (optional): in the app's **OAuth2** page, add the redirect URL shown in Admin → Discord, then paste the **Client Secret** into the same page.

**Who can sign in** (Admin → Discord):
- *Only members of this Discord server can sign in*: people who aren't in your server are turned away.
- *Set site roles from Discord roles*: map Discord roles to Admin, Raid Leader and Member (highest wins), and choose what happens to server members with none of them: wait for approval, become Members, or can't sign in.
- *How people join*: "Discord only" turns off new password accounts and puts Continue with Discord front and centre. Existing password accounts can still sign in.
- Roles update at every sign-in and every 15 minutes (or *Sync roles now*). Leaving the server or losing the role removes access. The Site Owner is never changed, and a role an admin sets by hand on the Members page sticks until they click *use Discord roles*.

The client ID and server are worked out automatically. Members can also add characters with `/character add` and link their site account with `/link`. Private channels need the bot's role added in Discord before it can post there; the Channels list shows which ones.

**Channel order:** a raid posts to the channel picked on the raid, else its instance's channel, else the default. Changing a raid's channel moves its post.

Prefer environment variables? `DISCORD_TOKEN` and `DISCORD_CLIENT_SECRET` override what's saved in the site.

## Backups

The site backs itself up once a day: a `.tar.gz` with a consistent copy of the database and the uploaded images (the simulator files are re-downloaded, so they're left out).

- **Where:** set `BACKUP_PATH` in the stack to a folder on the host, e.g. `/srv/backups/nobodys-business`. Leave it empty and backups go to the `raid-backups` Docker volume. The container runs as uid 1000, so if the site says it can't write there, run `sudo chown 1000:1000 /srv/backups/nobodys-business`.
- **When and how long:** Guild admin → Backups (owner only). Pick the hour (server time, `TZ` in the stack) and how many days to keep. The newest three are always kept.
- **Restore:** press Restore next to a backup, or upload a downloaded one. The current data is backed up first (a `-prerestore` file), the site restarts, and the restored data is swapped in before it opens. The replaced database is also left in the data folder as `nobodys-business.before-restore.db`.
- Copy the backup folder somewhere off the server now and then (a NAS or cloud drive). A backup on the same disk won't survive that disk failing.

## Running behind HTTPS

Put a reverse proxy (Caddy, Nginx Proxy Manager, Traefik, Cloudflare Tunnel) in front of port 3000. With Nginx Proxy Manager: add a Proxy Host for `raid.example.com` → `http://<docker-host-ip>:3000`, tick *Websockets Support* and *Block Common Exploits*, request a Let's Encrypt certificate on the SSL tab with *Force SSL*, and in **Advanced** add `proxy_buffering off;` so live strategy boards update instantly. The Portainer stack already sets:

```
SITE_URL=https://raids.example.com
TRUST_PROXY=true
```

## Configuration reference

See `.env.example`. All settings are optional except what each integration needs.

## Development

Needs Node 22.13 or newer (uses the built-in `node:sqlite`).

```bash
npm install
npm start          # web on :3000
npm run bot        # bot (needs the Discord variables)
```

Layout: `server/` (Express API, SQLite schema, auth, armory, bot API), `bot/` (discord.js bot), `public/` (no-build vanilla JS front end), `scripts/` (demo data).

### Adding a feature? Add it to the tour

`public/js/tour.js` holds the site tour. For any feature members will notice:

1. Bump `TOUR_VERSION` by one.
2. Add a step to `STEPS` with `v` set to the new version, where it fits in the full tour (the *Add your character* step stays last). Use `role` for features only some roles can use and `when` for optional ones.

Everyone whose saved tour version is lower sees the new steps once, as *What's new*. New accounts get the full tour.
