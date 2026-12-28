# Merge what two imports both hold: design

Asked for by the user on 2026-12-27: "de-duplication between imports so it only adds new data". Built in two pull
requests: the API, and then the Doubles page on Your record with what the Import page says of a run.

**Why.** A second resume, or a profile exported as a PDF, repeats most of the first one. Every import added all of it, so
the same job, degree, project and skill stood in the record twice.

**What.** A second import adds only what is new. Doubles that are in the record already are listed and merged with one
click each. Achievement lines that say the same work in other words are found by a local model, shown side by side and
decided by the user.

## The same thing

One function in code (`apps/api/src/facts/same.ts`) says it, for the import and for the record alike. Text is compared
without case, punctuation and spacing; `+` and `#` count, so "C", "C++" and "C#" stay three things. Dates fit when they
are equal as far as both give them, and a date that one side doesn't give fits any.

| Fact | The same when |
|---|---|
| job | employer and title are the same, and the dates fit. Without an employer or a title on either side: not the same |
| project | the name is the same and not "Untitled project", the dates fit, and two links don't differ |
| school | the institution is the same, the dates fit, and the credential is the same (below) |
| skill | the same canonical name of the skill dictionary |
| certification | the name is the same, and issuer and dates fit |
| achievement | the same line (spacing, case and a final full stop aside) in the same job or project |
| eligibility | the same topic and statement |

A credential is compared without a final " - BS" that abbreviates it (two or more capitals, the first of them that of the
credential) and without what follows a comma. The two have to be equal: one that only begins with the other ("Bachelor of
Science in Physics" beside "Bachelor of Science") is not the same. A school with a credential on one side only is not the
same.

The field of a school is a list of parts: what follows the commas of the credential, and the parts of the fact's own
field. Two fields are the same when every part of one side stands in the other, so a side that gives none fits any, and
two that each have a part which the other lacks differ. A merge or an import reads the parts the same way: where the
kept fact's own field is empty, the parts that it lacks are proposed for it, and where the field is taken, nothing is: a
merge then retires the fuller copy, and its further part with it, which the user sees beside the kept one before the
click. Parts are split at commas and compared one by one, so "A, B, and C" beside "A, B and C" is not the same, on
purpose: it is a doubt like any other.

Only active facts count, never retired ones, with one exception for an import: a line that the user dropped as a double
(below). **Every doubt is "not the same"**: a double that stays is a nuisance, a wrong merge hides a fact. So a thing
that matches several facts that don't match each other (a job without dates, and the same job held twice with other
dates) is matched with none of them.

## During an import

In the transaction that saves the facts:

- A match isn't added. Its lines go into the job or project of the match. A line that is there already, under any
  copy of it that the record holds, isn't added.
- A line that the user dropped with "Keep the first" or "Keep the second" counts as there, in the job or project where it
  stood, so a file that states it again doesn't bring it back. A fact that was retired in another way doesn't count.
- A later entry of the same file has to fit what the earlier entries that matched a fact state, so two stints beside
  an undated job don't both count as it.
- A line that is there already gets the skills that only the import states, and its results and dates where the line has
  none, but no parts: they are a reading of the same words.
- A project that the resume doesn't name is known by a line that it shares with an unnamed project of the record.
- Where the import states something that the fact lacks (a date, a location, a field, an issuer), a pending revision
  with only that added is proposed. Nothing that is stated is overwritten. Nothing is proposed when the fact's newest
  revision is pending or rejected, so also not between two entries of one import.
- A match with a rejected fact is not added again.
- The run keeps what it did, and `GET /api/import/:runId` gives it: facts added, entries that were there already, and how
  many of them got details to approve.

## Doubles already in the record

`GET /api/facts/doubles` computes them on every read; nothing is stored. A group is offered only when each of its facts
matches exactly the same facts. Rejected facts are left out. The one that is kept is the one in use, else the older. Each
group also gives `merged`, what the kept fact says after the merge and its approval, made by the function that the merge
proposes with.

The page shows each group as one table of the kept fact's fields, **Now** beside **After the merge**: what is added is
marked in words and stands first. Under it, for each double, what it states that the result doesn't hold, field by field
(a date that the result gives more exactly is held), or that everything it states is in the result. Then whether the merge
leaves a change to approve, and for a job, project or school how many further facts move under the kept one.

`POST /api/facts/doubles/merge` takes the kept fact, the others, their newest revisions and the versions that were shown
(a rejection shows another without a new revision), and answers 409 when the group is no longer what was shown. In one
transaction:

1. What the newest version of each other one adds to the kept fact (a value that it leaves empty, a skill of a line)
   is proposed as one pending revision of the kept fact, on top of its
   pending one if it has one. A merge approves nothing.
2. Where a double is the heading of another job, project or school, every fact of that container moves into the kept one,
   and the emptied container is deleted. A double is left out of its group when that container has another heading
   that is not part of it (a second title, say).
3. The others are retired. Their history stays.
4. Open drafts are put right (below).

An import and a merge come one after another, and no fact is revised, decided or retired while either runs.

## What refers to a container or a retired fact

| What | After a merge |
|---|---|
| `fact.container_id` | Moved to the kept container. It is no part of a revision, and no trigger guards it |
| A draft's entry of a job, project or school (its id is the heading fact's) | The units under a retired double move into the kept fact's entry. Where the draft has none (it was left out, or approved after the draft was made), the double's entry becomes it, with the kept fact's heading. What was left out under a double stays out under the kept fact, unless the draft shows that. Moved units lose their check and approval, as after an edit. More than 40 texts in one entry: the merge is refused with 409 |
| A draft's text that cites a retired fact (a doubled skill, achievement or certification) | The existing handling: it is flagged as not in use, and the draft can't be finalized until it is edited, removed or tailored again |
| A finished version | Stored whole, with the container ids and revisions it had. It stays as it was, and says that facts changed where a retired fact is part of it |
| A stored assessment of a posting that cites a retired revision | The existing handling of changed evidence |
| An answer to a posting's question whose fact is retired | The existing handling: the question is unanswered again |
| What a fact lacks and its dismissals | Read from active facts, so a retired double drops out. A dismissal is not copied |

So no draft and no version breaks, and nothing in a finished version is written again.

## Lines that may say the same

Workflow `find_doubles`, run by the user's click (`POST /api/facts/doubles/find`), on a local model only, with no outside
fallback. For each job or project that holds lines from more than one source (an imported file, or the user), the lines
of each later source are compared with those of the earlier ones, at most 30 against 10 in one
call, and fewer where they are long: any call fits the context that the README gives a local model. Code checks every
label of the reply. What it said is stored per pair of **revisions**, so a changed line is compared again. It goes on like
the reading of lines for details: one call after the other, each saved as it comes, for at most an hour, the unanswered
ones last.

A pair is shown while both lines are in use or waiting, stand in one job or project, and are the revisions that were
compared. The user chooses **Keep both**, **Keep the first** or **Keep the second** (the other is retired):
`POST /api/facts/doubles/lines`, with the versions that were shown. The choice is remembered for the two facts, with the one that was dropped. Nothing is preselected, and nothing happens by itself. Lines of two
jobs are compared only after the jobs are merged.

**Not included:** merging lines into one text, comparing lines of one source with each other, undoing a merge.
