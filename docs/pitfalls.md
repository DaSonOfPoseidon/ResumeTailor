# Pitfalls

Classes of bug that reviews have caught here. Check every change against them, and add an entry when a review finds a
new class.

- **Docs and manifests that run ahead of the code.** A doc, npm script or workspace list names a command, file or folder
  that the repo doesn't have at that commit. Check that every one of them exists on the branch, or that a doc says when
  it arrives. Found by the gate in the review setup branch (`CLAUDE.md`'s check command, before `package.json` existed)
  and in the foundation branch (the `apps/web` workspace and the API's `start` script, before their code existed).
- **A database guard that misses a write path.** A trigger or revoked privilege covers some statements but not all that
  reach the same rows. Postgres row triggers don't fire on `TRUNCATE`, including one that cascades through a foreign
  key. For every protected table, test UPDATE, DELETE and TRUNCATE, both as `rt_app` and as the owner. Found by the gate
  in the foundation branch (`apps/api/src/db/immutability.ts`).
- **A copied setting that goes stale.** A row stores a copy of a setting when it is first created, and later code checks
  the copy, so changing the setting has no effect. Check against the setting in use and keep the copy as a record only.
  Found by the gate in the model layer branch (`reserve` in `apps/api/src/llm/budget.ts` checked the limit stored when
  the month began).
