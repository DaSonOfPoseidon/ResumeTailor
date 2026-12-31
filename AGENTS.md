# AGENTS.md

Instructions for AI agents (Codex, Claude) working on this repository. Claude also reads `CLAUDE.md`.

## Code Review Rules

Codex's PR review and the pre-push review gate both follow this section. Rate every finding on this scale:

- **P0**: data loss, a security hole, or a change that breaks the main path for everyone. Never merge.
- **P1**: wrong behaviour on a real path, untrusted input that can be misparsed, a broken project invariant
  (below), or a doc that would lead a user to do something harmful.
- **P2**: an edge case that breaks (0, max, max+1, empty, error paths), a doc or comment promise the code
  doesn't keep, a test that can pass while the code is wrong, or CI/script behaviour that differs from its
  description.
- **P3**: a minor issue a strict reviewer might still flag. The gate's P3s, and Codex's of the first two
  rounds, are kept pending while the PR is open (its code isn't live) and filed as follow-up issues when it is done, unless
  a later commit for the PR fixes them: one is fixed in a round that already needs another review.

Every finding needs a concrete failure scenario (input or state → wrong result). Don't flag style, naming,
or anything CI already checks (formatting, lints, tests).

### Project invariants

Some of these name code that lands in later pull requests. Apply each one from the pull request that adds its code.

- **No unsupported claims.** Nothing reaches a finalized document unless approved, current revisions of active facts
  support it. A note or a click alone never clears a truth-check flag. Any edit to a unit wipes its validation and
  approval. A form answer (`form_answer`) is no fact and supports nothing in a document, and one given for another
  application only suggests.
- **Append-only history.** Rows in the tables listed in `apps/api/src/db/immutability.ts` never change or disappear
  (`stored_file`: only rows a version owns). A trigger enforces it, and `rt_app` also lacks the privileges, except on
  `stored_file`, where the trigger is the only guard. A change to one of these records is a new row.
- **Local → external needs the user's click.** When a task's primary model is local, it never falls back to an external
  one by itself. The user sees what would be sent first, and the approval covers that one workflow step (its retries
  included) and that one model. Every contact detail that the user confirmed, in the profile or
  for an imported file (`confirmedContacts`), is redacted from every external prompt.
- **Untrusted input.** Job postings, uploaded resumes and model output are untrusted. Prompts wrap them in delimiters
  and name them as data, models get no tools, every output is validated with Zod, and the UI shows them as text, never
  as HTML. Uploads are checked for size and type before they are parsed.
- **One door to the models.** Every model call goes through `LlmService.run`. Only `apps/api/src/llm/` imports provider
  packages.
- **Least privilege.** The `web` service gets `rt_app`'s database URL and no other role's password, and never the
  backup key. Every API route except the health checks needs a verified Cloudflare Access identity on the allow list.
- **Secrets and personal data stay out of the repo**, which is public: no `.env`, keys, real domain, names, emails or
  resume text in code, docs, fixtures or commit messages. Fixtures use an invented person. API keys are read from the
  environment and never accepted over HTTP, stored in the database or logged.
- **Money is integer USD micros**, never a float.
- **Migrations** are generated with `npm run db:generate -w apps/api`, and a merged one is never edited.
- **Commits** follow Conventional Commits and carry no attribution lines.

### Known pitfalls

Classes of bug past reviews caught here are in [`docs/pitfalls.md`](docs/pitfalls.md); check every change
against them. An entry is `- **Title.** body` or a `## Title` heading with its body below.

### Known false positives

Findings past reviews raised that were judged wrong are in [`docs/false-positives.md`](docs/false-positives.md);
the gate shows them to its reviewers. Add an entry when a finding is answered "not valid" or waived.

## PR loop

- checks: `npm run lint && npm run format:check && npm run build && npm test`
- merge: yes
