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
- **A detail matched only the way it is stored.** Redaction looks for the stored form of a contact detail, but resumes
  write it differently: "DOE, JANE", a name without its accents or with a curly apostrophe, a national phone number with
  its leading 0. Match on a folded copy of the text, and test the forms people and PDFs use. Found by the gate in the model layer branch
  (`apps/api/src/llm/redact.ts`).
- **A failed call charged wrongly.** Whether a failed model call costs money depends on how far it got: never connected or
  refused with an HTTP error (nothing), answered but unusable (its real tokens), cut off or unknown (the reservation).
  Check each case, an empty reply and an unreadable 200 included, and count everything the request sends, the schema
  too. Found by the gate in the model layer branch (`apps/api/src/llm/run-task.ts`).
- **An error that skips the fallback.** An outage is thrown past the code that would try the next model, or is classed as
  permanent. Check that every passing failure, DNS lookups and empty replies included, reaches the chain. Found by the
  gate in the model layer branch (`runEntry` in `apps/api/src/llm/run-task.ts`).
- **One slot for something there can be several of.** A second approval overwrote the first, so the user was asked for the
  two in turn forever. When a loop can ask for more than one, store them all. Found by the gate in the model layer branch
  (`job_step`'s approved external model).
- **An option a library drops without an error.** The OpenAI-compatible provider ignored the output schema and only warned,
  and the Ollama one sent the token limits where Ollama doesn't read them.
  Check in the library's source, or by looking at the request, that what is passed is really sent. Found by the gate in
  the model layer branch (`apps/api/src/llm/providers.ts`).
- **Cleanup only on the retry path.** Work left open by a dead worker was closed when the step was picked up again, but not
  when it was given up on, cancelled, or belonged to no step. List every way the work can end and clean up in each.
  Found by the gate in the model layer branch (`apps/api/src/jobs/workflow.service.ts`).
- **A search loop that may not move on.** A loop continues from where the last match ended, and an odd match (here, a phone
  number in full-width digits) ends where it began, so it never finishes. Make every pass advance by at least one. Found
  by the gate in the model layer branch (`findPhones` in `apps/api/src/llm/redact.ts`).
- **Locks taken in two orders.** Two transactions update the same two rows in opposite orders and deadlock when they
  meet. In `apps/api/src/jobs/workflow.service.ts`, lock the run before its steps. Found by the gate in the model layer
  branch.
- **A regex that is slow on hostile text.** Postings and resumes are untrusted, and a pattern such as `x+@` or `x+$` takes
  quadratic time on a long run that doesn't match, which blocks the whole process. A loop that searches the
  rest of the text again for every match is as slow. Anchor the start, trim with a loop, read one match at a time, and
  time it on 200,000 characters. Found by the gate in the model layer branch (`apps/api/src/llm/redact.ts`).
- **Valid JSON that Postgres refuses.** `jsonb` takes neither NUL characters nor unpaired surrogates, so model output with
  one fails when it is saved, after it was paid for. Check it with the schema. Found by the gate in the model layer branch
  (`apps/api/src/llm/run-task.ts`).
- **A fragment taken for the whole.** A lenient parser that fails on the full reply digs out a smaller valid piece, such as
  an object nested in a truncated one, and that piece passes validation. Only accept a candidate that isn't inside a
  broken one. Found by the gate in the model layer branch (`apps/api/src/llm/output.ts`).
- **Replacing text that can't be put back.** Text is swapped for a placeholder and restored later, but the match took more
  than the value (a slash after a URL), or the input already held the placeholder's own text, which then comes back as a
  contact detail. Check that redacting and restoring gives back the same text, hostile input included. Found by the gate
  in the model layer branch (`apps/api/src/llm/redact.ts`).
- **Text the database refuses.** Postgres rejects NUL characters and unpaired surrogates in `jsonb`. A posting, a provider's
  error or a model's reply that holds one makes the write that saves it fail, often after the call was paid for. Pass
  outside text through `storableText` (`apps/api/src/db/storable.ts`) before it is stored. Found by the gate in the model
  layer branch.
- **Treating every script like Latin.** Stripping "accents" from all text turns a Korean syllable or a Japanese kana into
  another letter, so different words compare equal. Strip marks only in scripts where they are optional, and test with a
  word that differs by one mark. Found by the gate in the model layer branch (`apps/api/src/llm/redact.ts`).
- **A deadline shorter than the work it covers.** A job expires while the longest work it may legitimately do is still
  running, and is run and paid for again. Bound every part of the work in its schema, and test the deadline against the
  product of those bounds. Look for limits nobody set, too: Node's `fetch` waits only 300 s for an answer. Found by the gate in the model layer branch (`apps/api/src/jobs/boss.ts`).
- **A check on the first address only.** The configured URL is checked (local, allowed), and then the HTTP client follows a
  redirect to one that isn't, with the request's body. Refuse redirects wherever the address matters. Found by Codex on
  PR #3 (`apps/api/src/llm/providers.ts`).
- **A lost worker that still writes.** A job is given to a second worker, but the first is slow, not dead, and its late
  result passes a `status = 'running'` guard that the second one satisfies. Number the claims and guard every write with
  the number. Found by Codex on PR #3 (`apps/api/src/jobs/workflow.service.ts`).
- **Money held by nothing.** An amount is reserved in one transaction and the row that explains it is written in the next;
  a crash in between leaves a hold no recovery can find. Write both in one transaction. Found by Codex on PR #3
  (`apps/api/src/llm/run-task.ts`).
- **A secret inside a field that isn't one.** Keys are refused in their own field but accepted in a URL
  (`https://user:key@host`, `?api_key=`), and then stored and returned. Accept only the parts of a URL the feature needs.
  Found by the gate on the settings API (`packages/shared/src/settings.ts`).
- **A schema wider than its column.** A number above 32 bits, a NUL or an unpaired surrogate passes validation and fails in
  Postgres as a 500. Give every stored field the limits of its column. Found by the gate on the settings API
  (`packages/shared/src/settings.ts`).
- **Checked one lookup, connected with another.** A hostname is resolved and checked, then the HTTP client resolves it
  again and may get a different address. Do the check inside the lookup that the connection uses. Found by Codex on PR #3
  (`apps/api/src/llm/locality.ts`).
- **A setting nothing reads.** A limit is validated, stored and shown, but no code enforces it. For every setting, test
  what it changes. Found by Codex on PR #3 (`maxConcurrency`, now in `apps/api/src/llm/slots.ts`).
- **A fake nothing uses any more.** Code moves to another dependency, and the test that overrides the old one still passes
  for a different reason. Assert that the fake, or the failure it stands for, was reached. Found by the gate on the
  settings API (`apps/api/src/health/health.e2e.spec.ts`).
- **Measured after it was over.** A test counts waiting queries, open handles or running calls once everything has
  finished, so it always finds few. Sample while the work is held up, and see the test fail with the limit removed. Found by
  the gate on the settings API (`apps/api/src/health/health.spec.ts`).
- **A list of error codes that is never complete.** Failures are told apart by the names a library gives them, and the
  next version of it renames one or adds another. Tell them apart by the step they came from where that is possible. Found
  by the gate on the settings API (`apps/api/src/llm/providers.ts`).
- **A blank field read as zero.** `Number('')` is 0, so a cleared input saves a value nobody typed. Check the text before
  converting it, and name the field in the message. Found by the gate on the web app
  (`apps/web/src/app/settings/models.page.ts`).
- **A mock kinder than the server.** A page's test passes because its fake accepts a request that the real API refuses.
  For each request a page can send, know the rule the server applies to it. Found by the gate on the web app
  (`apps/web/src/app/settings/tasks.page.spec.ts`).
- **A test script that doesn't end.** A runner that watches in a terminal exits in CI and hangs for a person. Turn watching
  off in the script. Found by the gate on the web app (`apps/web/package.json`).
- **Steps that undo each other.** A test moves an item up and then down and checks only the end, so it passes when neither
  works. Check after each step. Found by the gate on the web app (`apps/web/src/app/settings/tasks.page.spec.ts`).
- **An image with other packages than the tests had.** npm nests a package below a workspace when versions differ, and an
  image that copies only the root `node_modules` loads the other version without an error. Copy the nested folders, and
  compare the image's versions with the lockfile. Found by the gate on the deployment files (`Dockerfile`).
- **Instructions nobody ran.** A runbook or a hint names a step that doesn't do what it says: a restart that keeps the old
  environment, a request sent before the app listens, a `umask` that makes the checkout unreadable to containers. Run every
  command of a document as written, in one shell and in order. Found by the gate on the deployment and backup files.
- **A backup whose key is only on the server.** The restore needs a secret that is lost with the machine. The setup, not only
  the runbook, has to say what to keep elsewhere. Found by the gate on the backup files (`ops/backup/install.sh`).
- **Two readers of one untrusted file.** Limits checked with one library don't bind another that opens the file again and
  counts differently. Check and use with the same reader. Found by the gate on the resume import (`extract-child.ts`).
- **Extraction that glues lines together.** Text lost its line breaks, so a phone number stuck to its neighbour and the
  redaction could not see it. Test an extractor with every kind of break. Found by the gate on the resume import.
- **A pattern that tries every start.** `/\s+$/` and `/<\s*\/?\s*x/` take quadratic time on a long blank run, and they block
  the whole app. Test each pattern that sees untrusted text with a long run of what it skips. Found by the gate on the resume import.
- **A bad answer in the cache.** The caller refused a result that the cache had already taken, so every retry got it again.
  Put such checks in the task's schema. Found by the gate on the resume import (`import.service.ts`).
- **A schema the provider refuses.** Structured output has limits of its own, such as 16 union parameters at Anthropic. Use
  no unions and no length keywords in what a model returns. Found by the gate on the resume import (`import-resume.ts`).
- **A required field that the source may lack.** A model that must fill it in invents a value. Every field that a resume or
  posting can leave out needs a way to say so. Found by the gate on the resume import (`import-resume.ts`).
- **Work that only the address bar knows.** A page followed a run by the id in its URL, so leaving the page lost it while the
  API refused to start another. Whatever runs or waits on the server needs a way back from the page. Found by the gate on the
  import page (`apps/web/src/app/facts/import.page.ts`).
- **A page whose first request is a change.** The API sets the XSRF cookie on a GET, so a page that only posts is refused when
  it is opened directly. Load something first. Found by the gate on the import page.
- **A consent that names nothing.** A button to send data stayed active while the receiver's name was unknown. Ask only when
  everything the user agrees to is on the screen. Found by the gate on the run status (`run-status.ts`).
- **One click for what can't be undone.** An action without a way back ran on the first click. Use `ConfirmButton` for it.
  Found by the gate on the facts page (`apps/web/src/app/facts/facts.page.ts`).
- **A form built on an old version.** A save was refused because the data had changed, and the page kept the old version, so
  every further save was refused too. After a conflict, load again and keep what was typed. Found by the gate on the facts page.
- **A filter that takes a requirement with it.** A sentence was removed as boilerplate for one phrase, though it also asked
  for something. Before text is dropped, test it with a sentence that holds both. Found by the gate on the posting cleanup
  (`apps/api/src/postings/normalize.ts`).
- **Hidden in another notation.** A check for invisible text knew one way to write a value and not another. List the
  notations, and test both directions: what is taken for hidden, and what isn't. Found by the gate on the posting cleanup.
- **An order that is right by accident.** A sorting test created its rows in the order it expected. Create them in the
  opposite order. Found by the gate on the applications (`applications.e2e.spec.ts`).
- **A guess where the answer is unknown.** How a page looks was worked out from its source alone, with defaults for what
  the code could not read, and shown text was removed. Act only on what the input proves, and let the rest do the lesser
  harm. Found by the gate on the posting cleanup (`apps/api/src/postings/normalize.ts`).
- **A cut through a character.** `slice` can split an emoji, and Postgres refuses the half that is left. Pass text that was
  shortened through `storableText`. Found by the gate on the posting cleanup (`apps/api/src/postings/injection.ts`).
- **Evidence of the wrong kind.** A permit counted as met because of an unrelated fact. Check that a fact can show the
  requirement, and not only that it exists. Found by the gate on the scoring (`apps/api/src/scoring/settle.ts`).
- **A fact that doesn't hold now.** An expired certification still showed a certification requirement as met: only its
  kind was checked. A fact with dates can be over or not yet true; compare them with `now` in code, on every path that
  accepts it as evidence, the user's own answer included, and for every kind of requirement that it can show. Found by the
  gate on the scoring (`apps/api/src/scoring/settle.ts`).
- **A choice that lost a side.** A check dropped one alternative of "A or B", and the other one became a strict
  requirement. When a part is removed from a group, test what the group then means. A part that stays unverified gets no
  credit, and the user is not told that the source says it. Found by the gate on the quote check
  (`apps/api/src/postings/requirements.ts`).
- **A limit that a right answer breaks.** A model was asked for every related fact, and its schema refused more than 100.
  Compare each limit of a schema with what the prompt asks and with how much input there can be: derive it from the same
  constant, state it in the prompt, or drop it. Found by the gate on the fit assessment (`fit-assessment.ts`).
- **An encoding that hides from the redaction.** `<` was written as `\u003c` before the prompt was redacted, and the
  letter at its end hid the contact detail after it. Whatever changes text on its way into a prompt puts no letter or
  digit next to it. Test the redactor on the finished prompt. Found by the gate on the fit assessment
  (`apps/api/src/llm/tasks/fit-assessment.ts`).
- **A click that follows the record.** A user's answer was stored as the id of its fact, so a later version with other
  content inherited "met". What a user confirms is one version: count it only while that version is the one in use. Found
  by Codex on PR #47 (`apps/api/src/postings/applications.service.ts`).
- **A name cut at its punctuation.** A whole-word check took any character but a letter or digit as the end of a word, so
  "C" was found in "C++" and "C#". Test matching with names that hold punctuation, and with the same marks used to join
  words ("Java+Spring"), which must not drop a real match. Found by Codex on PR #47 and the gate
  (`apps/api/src/postings/requirements.ts`).
- **A record made for an action that was refused.** A page created the school that a degree answer needs in a request
  of its own, so a refused answer left an empty school that nothing in the app removes. Make what an action needs in the
  action's own transaction, and test that a failure there leaves nothing. Found by the gate on the gap questions
  (`apps/web/src/app/applications/gap-question.ts`).
- **A list that takes in ordinary words.** A list of codes was added so that more lines would match, and some of its
  entries are common abbreviations in the same text (`IT`, `SE` and `AE` as countries), so a skills line became an
  address. Test each kind of entry against the text that must not match, and keep only what the feature needs. Found by
  the gate on the contact block (`apps/api/src/import/contact-block.ts`).
- **An exemption granted unless a listed word forbids it.** A duration needed no metric unless one of some verbs stood
  before it, so "eliminated" and "trimmed" passed. Grant an exemption on what the text does show, not on the lack of a
  word. Found by the gate on the amounts of a text, in a parser that is since gone.
- **An exclusion with no word end.** A list meant for "double-check" also matched the start of "doubled downloads" and
  "digital sales", so real claims were never read. End each excluded word at a boundary, and keep a list to the form it
  is for. Found by the gate on the code checks, in a parser that is
  since gone.
- **More skipped than was judged.** After one number of a chunk with no spaces was taken for part of a name, the scan
  jumped to the chunk's end, so "p99:40%" lost its 40%. Skip only what was looked at. Found by the gate on the code
  checks, in a parser that is since gone.
- **A rule for digits but not for number words.** Digits in an employer's or a certificate's name were left to the name
  check, but "Two Sigma" was still read as a count. Apply an exemption to every reader of the same value. Found by the
  gate on the code checks, in a parser that is since gone.
- **A word accepted but not used.** The words of a title and an employer were let into a length of experience as
  known ones, but the months of all the cited jobs still counted, so "8 years of experience as a Manager" passed. A word
  that narrows a claim must narrow its evidence, or the claim is not exempt. Found by the gate on the code checks
  (`apps/api/src/truth/code-checks.ts`).
- **A plain object looked up by a word of the text.** `SCALES[word]` found `constructor` on the prototype, so
  "constructors" was read as a number. Look up words from input in a `Map` or with `Object.hasOwn`. Found by the gate on
  the code checks, in a parser that is since gone.
- **A negative end of a slice.** For a number in the first word, `slice(0, -1)` made the last word of the text the word
  "before" it, so "365 users moved to Office." took 365 for part of "Office 365". Clamp a computed bound at 0. Found by
  the gate on the code checks, in a parser that is since gone.
- **An exemption decided from one side.** A length of experience was exempted by the words after the number only, so
  "Mentored interns with 5 years of experience" passed on the user's months. A claim is read whole: who it is about
  stands before it. Found by the gate on the code checks (`apps/api/src/truth/code-checks.ts`).
- **A way out that leads nowhere.** A page said that an edit was why a requirement is unknown, and offered a new analysis,
  when the edit had shortened a job's dates, which code counts and no analysis changes. Before a page offers an action
  for a state, work out what the action would do with the data as it is now. Found by the gate on the changed evidence
  (`apps/api/src/postings/applications.service.ts`).
- **A name found inside a longer term.** An employer of another job was reported wherever its word stood, so the
  "Google" of a listed skill "Google Cloud" was a mismatch. Look at the longest thing the evidence has at that place
  first. Found by the gate on the code checks (`apps/api/src/truth/code-checks.ts`).
- **A list of what is wrong that never ends.** Imported results were read from free text with lists of hedges, ranges,
  scales and units to refuse, and every review found another. Where a wrong value is worse than none, accept only
  listed shapes, copy every piece from the source, and test near misses: what may follow and precede each shape. Found
  by the gate on the import of results (`apps/api/src/import/stated-result.ts`).
- **A rewording that moves a number.** "Cut load time as sales grew by 30%" became "30% reduction in load time as
  sales grew": a copied piece may hold a second clause, which code can't tell. Write only wordings that keep the order
  of the source's words. Found by the gate on the import of results (`packages/shared/src/wordings.ts`).
- **A cut just after what qualifies it.** A count's lead-in was the words back to the first that was no filler, so
  "a maximum of 40 calls" became "of 40 calls", and "Failed to migrate 40 services" became "migrate 40 services". No
  word list says where a qualification starts: copy from the start of the line, or place nothing. Found by the gate
  and Codex on the import of results (`apps/api/src/import/stated-result.ts`).
- **Half of a pair.** A copied fragment ended inside a bracket, so "Hosted meetups (for 40 users)" was worded
  "Hosted meetups (for 40 users", and a list of pairs missed `„` and `（`. When a piece is cut from a line, name the
  marks that may stay, and test them by Unicode property. Found by the gate on the import of results (`apps/api/src/import/stated-result.ts`).
- **A record that can be made and never completed.** A job made for an achievement, or whose job fact was retired, had
  no title or dates, and nothing could give it them: every new job fact made a new job. Where a form or an import can
  leave a container or record without a part, check that something adds the part to that same record. Found by the gate
  on adding facts by hand (`apps/web/src/app/facts/add-fact.ts`).
- **A family of words listed one by one.** A list of number words held "tenfold" but not "fivefold", "tripled" but not
  "quintupled", and "hundred+" passed as one unknown word. Where words are formed by a rule, match the rule, and split
  at every mark, not only at those seen so far. Found by the gate on the code checks
  (`packages/shared/src/wordings.ts`).
- **A copy that never takes in what came later.** A draft's entries were made once from the approved facts, and no
  route added one or made the draft again, so a job approved afterwards could never appear in it. For what is copied
  from a record at creation, say how a later addition, change and removal reach it. Found by the gate on the drafts
  (`apps/api/src/drafts/draft.service.ts`).
- **A check that isn't told where the text stands.** A unit was checked against the facts it cites and never against its
  entry, so one employer's work passed under another employer's heading. Where the place of a text says something about
  it, check the text together with its place, on every path that can put it there. Found by the gate on the drafts
  (`apps/api/src/truth/code-checks.ts`).
- **A comment that promises a check nobody makes.** A comment said that a limit covered all the preview pages together,
  and another that the tests checked a binary's version, and no code did either. For each sentence of the kind, find the
  line that makes it true, and a test that fails without that line. Found by the gate on the renderer
  (`apps/api/src/render/typst.ts`).
- **One piece of evidence counted twice.** Each thing to be found in a text was searched from the same place, so the
  organisation "Developer Tools" also showed the title "Developer" that had been left out. Give each thing a place that
  no other has taken, and test with one that holds another. Found by Codex on PR #83
  (`apps/api/src/render/extraction-check.ts`).
- **Sent after a preview that didn't show it.** The user approved an external model on a preview of the data as it was,
  and the step read the data again, so text added or edited since went out unseen. Keep what a preview showed, and ask
  again before anything else is sent. Found by the gate on the truth checks (`apps/api/src/truth/truth.service.ts`).
- **A guard sized to the examples in hand.** A model said a result in its own words and added its label too, and the
  check looked for 4 words written twice, as in the two lines that had been seen, so "served 40 teams" twice passed, and
  so did "reduced costs, reducing costs by 40%". Compare with the thing that must not be said again, not with a length,
  and test a guard with the shortest case of what it refuses. Found by the gate on tailoring
  (`apps/api/src/drafts/tailor.ts`).
- **Matched and then dropped.** Of several new lines that matched one text of the user, only the first was offered for it,
  and the others were neither written nor suggested. Where several items can match one record, test two of them, and
  check where each one ends up. Found by the gate on tailoring (`apps/api/src/drafts/draft.service.ts`).
- **A match that looks in one place only.** New text was compared with the user's text of the same entry only, so when
  a newer title took over a fact, its line was written there while the user's text about it stayed under the older one.
  When looking for what the user already has of a record, search every place where it can stand, and test with the
  record moved. Found by the gate on tailoring (`apps/api/src/drafts/draft.service.ts`).
- **A versioned file changed in place.** The resume template was edited under version 1, whose hash a database keeps, so
  the API would refuse to start on one that had run before. A change of a file that is recorded under a version number
  takes a new number, also before the first deployment. Found by the gate on the preview and links
  (`apps/api/src/render/template-sync.ts`).
- **A figure for a name that can move.** The README gave download, disk and memory sizes beside a model named without a
  tag, which means `latest` and can be repointed to another model at any time. Name the version a figure was measured
  on, for models and images alike. Found by the gate on the local model service (`README.md`).
- **A revision that doesn't count all that a result rests on.** Finalizing gave back the version there was for a draft
  revision, though facts, cleared flags, the analysis, the score and the template change without one. Reuse a result only
  while everything that it records is the same, and hash all of it rather than a list of its parts. Found by the gate on
  finalizing (`apps/api/src/versions/finalize.service.ts`).
- **A failed run that had saved something.** Calls were taken from succeeded runs only, though a step of a run saves what
  it made before a later step fails. Ask which step saves each result. Found by the gate on finalizing
  (`apps/api/src/versions/finalize.service.ts`).
- **A refusal for another reason.** A test expected a statement to fail and took any failure, so a foreign key stood in
  for the append-only trigger that it was about. Check for the error of the guard under test. Found by the gate on the
  backup test (`ops/backup/test/run.sh`).
- **Two things taken for one kind because they stand together.** Terms that share a quote were taken for a list of
  tools, so "software development experience with Java" lost the years of the user's jobs for the general phrase. Read
  what stands between them, and test a sentence where two things only share it, and one where nothing stands between
  them: `every` is true of an empty list. Found by the gate on reading postings
  (`apps/api/src/scoring/settle.ts`).
- **A claim used before the check that can drop it.** A choice was formed from a model's quote before the quote was
  looked up in the posting, so an invented "Java or C#" made two requirements alternatives. Check first, then build on
  what is left. Found by the gate on reading postings (`apps/api/src/postings/requirements.ts`).
- **A cancel undone by what runs by itself.** A line was saved while a check ran, so when the user cancelled that check
  the page started another at once. What starts by itself has to drop what it was waiting to do when the user stops it.
  Found by the gate on the draft editor (`apps/web/src/app/drafts/draft-store.ts`).
- **A click that acts on what came in after it.** A queued request read the line when it ran, not when the button was
  clicked, so a read answered in between let the user approve or remove text they never saw. Keep what the page showed
  at the click, and send nothing when it no longer holds. Found by the gate on the draft editor
  (`apps/web/src/app/drafts/unit-card.ts`).
- **A follow-up started from the success path only.** A check was to follow the last pending edit, but only a save that
  worked asked for it: a text that was taken back, emptied or refused ended the wait without one. Run the follow-up from
  the one place that every ending passes. Found by the gate on the draft editor (`draft-store.ts`).
- **Stuck under something else that sticks.** Two sticky elements had their own `top`, and the status bar covered the
  head of the preview once the page was scrolled. jsdom lays nothing out: scroll the built page in a browser and compare
  the boxes. Found by the gate on the draft editor (`apps/web/src/app/drafts/editor.page.scss`).
- **An older read written over newer state.** A page asked for a draft's runs, waited behind a queued save for the draft
  itself, and then wrote the old runs over the check that had started meanwhile. Around every await that precedes a write
  of state, ask what else can set it, and write only what is still the newest. Found by the gate on the draft editor
  (`apps/web/src/app/drafts/draft-store.ts`).
- **A message that outlives what it names.** A refusal to finalize was hidden only when the draft's revision changed,
  but an approval or a check changes what stands against a line without a new revision, so the refusal stayed after the
  user had fixed it. Clear a message about a state when any part of the state that it speaks of changes, and test a fix
  that changes each part. Clear it rather than hide it, or it comes back once the state reads as before. Found by the
  gate on finalizing (`apps/web/src/app/drafts/finalize.ts`).
- **A date that a model is left to judge.** A model doesn't know today's date: a bare graduation date was read as ahead
  by one prompt, and could be read as behind by another, so a degree still being earned passed as earned. Code compares
  dates and tells the model what they mean, in every prompt that carries them. Found by a local model trial and the gate
  on the truth check (`apps/api/src/scoring/comparison.ts`).
- **The user's words taken for a dictionary.** Every skill that the user claimed counted as a named tool, so a claimed
  "Project management" made the years of the jobs stop counting. What a rule takes from free entries of the user has to
  be tried with the generic phrases that people put there. Found by the gate on the years of a tool
  (`apps/api/src/scoring/settle.ts`).
- **One of several decides for all.** An item had two quotes, and the one that offered a choice moved it there, so what
  the other quote asked for by itself was lost. Where a thing has several sources, ask what each of them says of it.
  (For a choice in a posting this was then decided the other way, on purpose: see section 6 of the design.)
  Found by the gate on the reading of postings (`apps/api/src/postings/requirements.ts`).
- **A failure stored as an answer.** A line for which the model's reply was of no use was saved as read, with nothing
  found, so no later reading asked about it, also after the setting that cut the reply off was fixed. Store only what
  was answered, and leave a failed item open. Found by the gate on the reading of lines for details
  (`apps/api/src/facts/gaps.service.ts`).
- **A cut at a list of marks.** A piece of a line was cut at the few marks that were listed, so it could carry half a
  bracket pair or run over the end of a sentence. When text is copied out of a line, keep what is known to be plain,
  rather than stopping at listed marks, and test a pair, a sentence end and a dash. Found by the gate on the drafts of
  results (`apps/api/src/facts/find-details.ts`).
- **What came from the old version, carried onto the new one.** After a conflict a page moved to the newest version but
  kept an editor holding the whole old record, and ticks read from the old text, so the next save undid or contradicted
  the change made elsewhere. List everything that was built from the old version, and say for each what happens to it:
  only what the user typed is carried over, and a form that holds the whole record can't be saved over the new one.
  Test it with what is incomplete or no longer shown, and check the message that says what stays.
  Found by the gate on filling the gaps (`apps/web/src/app/facts/gaps.page.ts`).
- **Read from one place, carried over from another.** Two schools counted as the same by a field written after the
  comma of the credential, but what filled one from the other copied only the separate field: the field was lost, or
  was added beside the credential that held it. Where a comparison reads a value from somewhere, whatever carries it
  over reads it there too, through the same function. Found by the gate on merging doubles (`apps/api/src/facts/same.ts`).
- **The older version folded first.** A merge added what a double's versions state, the approved one before the
  waiting one, and nothing is overwritten, so the value that the user had corrected won, and the double was retired.
  Where several versions of one record count, say which speaks for it, and test a correction. Found by the gate on
  merging doubles (`apps/api/src/doubles/doubles.service.ts`).
- **Matched against what was, not what was just written.** An import kept the record in memory and added to it what it
  created, but not what it matched: two stints both counted as one undated job, and the second employment was lost. A
  loop that compares against state it also changes updates that state for every entry, matched or added. Test two that
  fit the same one and not each other. Found by Codex on merging doubles (`apps/api/src/import/import.service.ts`).
- **A rule loosened, and the promise beside it left.** Two schools came to count as the same when one field only held
  more parts than the other, while a field that is filled in is never changed, so the README's "what the new file adds
  waits for your approval" no longer held. When more things count as the same, say for each extra thing what carries it
  over, or that nothing does. Found by the gate on merging doubles (`apps/api/src/facts/same.ts`).
- **One record that was also another one's cover.** An import stopped overwriting the saved contact details, but the
  steps after it redacted with the saved ones only, so what only the new file held would have reached an external
  model. When a value is no longer always written, look at everything that reads it, and at what each reader took it to
  hold. Found by the gate on keeping the saved contact details (`apps/api/src/import/import.service.ts`).
- **A state that only colour or shadow shows.** The page-size switch hid its radios and marked the chosen half with a
  background and an inset shadow, which forced-colors mode replaces or removes, so both halves looked the same. Where
  the native control is hidden, show it again under `@media (forced-colors: active)`, and look at the page with forced
  colors emulated. Found by the gate on the resume editor (`apps/web/src/app/drafts/editor.page.scss`).
- **A new task that a list of tasks misses.** A model task was added to the API and not to the pages' notes of which
  model gets what, so words went to a model that no page named, and a button was offered though none was set. When
  a task is added, search the whole repo for the name of its neighbour. Found by the gate on sorting requirements
  (`apps/web/src/app/applications/model-note.ts`).
- **Taken away before its replacement.** A change stopped asking about what still decided the result, and the other
  way to answer it was to come in a later change. Each change of a series has to work by itself: what is removed
  stays until what takes its place is there. Found by the gate on sorting requirements
  (`apps/api/src/postings/applications.service.ts`).
- **Decided without what settles it.** Code and then a model sorted a requirement by its term, though its number of
  years says what it is. Decide from every field that settles the answer, or send that field along. Found by the
  gate on sorting requirements (`apps/api/src/postings/sorting.ts`).
- **Words for a state that now covers more.** A new kind of requirement fell into a state whose words were written
  for another one, so a posting that asked for travel read "Only eligibility is asked for". When a state gains a way
  in, read its words for that way. Found by the gate on sorting requirements (`apps/api/src/scoring/score.ts`).
- **A model's answer that takes the check away.** A model alone could call a hard requirement something that every
  applicant claims, which took it out of the eligibility and the questions. What decides a result is guarded by
  code: an answer that would drop it doesn't count. Found by the gate on sorting requirements
  (`apps/api/src/postings/sorting.ts`).
- **Two rules for what counts.** Eligibility counted every side of a choice and the questions asked only the hard
  ones, so the soft alternative could never be confirmed. Where several readers pick which items count, one
  function says it and each of them uses it. Found by the gate on sorting requirements
  (`apps/api/src/scoring/score.ts`, `eligibilityItems`).
- **A row of the app's own in a history that the user reads.** A step in the middle of an analysis added a score,
  and the page, which shows the row before the last as "Before", showed that one instead of the user's. Before
  something new appends to a history, read how each reader picks its rows. Found by the gate on sorting
  requirements (`apps/api/src/postings/applications.service.ts`).
- **Calls in a loop under one job's deadline.** The sorting made one call for every 20 requirements in one step,
  and each call may take as long as the whole deadline was sized for. Where a step calls a model more than once,
  give each call a step of its own, or start none that could outlive the job. Found by the gate and Codex on PR
  #149 (`apps/api/src/postings/applications.service.ts`).
- **An id compared as text.** A UUID in capitals passes the pipe and finds its row in Postgres, but code that
  compares it with what the database returns finds nothing: a 500, or a check that is skipped. Take ids through
  `ParseIdPipe` (`apps/api/src/common/parse-id.pipe.ts`). Found by the gate on the form answers.
