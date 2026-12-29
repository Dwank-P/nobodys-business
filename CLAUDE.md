# Working on this repo

- Vanilla JS front end (`public/`, no build step), Express + `node:sqlite` back end (`server/`). Schema changes go in `server/db.js` as `addColumn` migrations.
- Keep personal domains and hosting details out of the repo; they live in the deploy environment.
- **Major features get a tour step**: a new page, section or way of working (not small tweaks, fixes or polish; members only want to hear about big changes). In `public/js/tour.js`, bump `TOUR_VERSION` and add a step with `v` = the new version (see the comment at the top of that file). Existing members then see it once as "What's new". Also add a line to the README's Features list.
- **Keep AI agents up to date**: when a feature is added or changed, update `server/agent-guide.md` (what it is, its words and rules) and give agents the tools for it in `server/mcp.js` (read tools for what members can see, act tools only for what they could do, same permission checks). Tool descriptions mention side effects, and times come back with `at()` (UTC plus the guild's local time).
- **AI feedback is the to-do list from agents**: before planning updates, read the open items (Guild admin → AI feedback, or the `agent_feedback` connector tool). When a change fixes one, mark it done there, or ask the owner to.
