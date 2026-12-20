# Working on this repo

- Vanilla JS front end (`public/`, no build step), Express + `node:sqlite` back end (`server/`). Schema changes go in `server/db.js` as `addColumn` migrations.
- Keep personal domains and hosting details out of the repo; they live in the deploy environment.
- **Every user-visible feature gets a tour step.** In `public/js/tour.js`, bump `TOUR_VERSION` and add a step with `v` = the new version (see the comment at the top of that file). Existing members then see it once as "What's new". Also add a line to the README's Features list.
