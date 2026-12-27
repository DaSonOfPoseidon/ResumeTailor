# Fill the gaps: design

Approved by the user on 2026-12-27. Built in two pull requests: the API first, then the page on Your record.

**Why.** An import leaves gaps in the record: achievements whose numbers are not stored as results (so no resume can use them), achievements without skills, projects and certifications without dates. The user finds them only by opening one fact after another.

**What.** "Fill the gaps" on Your record goes through the facts that lack something, one at a time. It shows what the fact's own words already say, asks for what only the user knows, and saves and approves the answer with one click.

**Approaches.** (1) A model proposes everything: refused, as it would have to guess what was never written. (2) Fixed questions only: the user would retype what already stands in the line. (3) Chosen: code finds the gaps, a local model reads out what the line says, code checks that against the line, and the user is asked for the rest.

**Rules.**
- Nothing is stored in a fact without the user's click. A suggestion is not a fact and is evidence of nothing.
- A value that a model suggests must stand in the fact's own line, or it is dropped. A result that code can place exactly is ticked.
- Any other result is a **draft**: what the model read, to fill the result form with, shown unticked with "Please check". Its amounts stand in the line, none without a unit or a scale beside it that code knows, and so do its words; a word that doesn't is left empty, as is one of a pair of marks without the other. The lead-in of a count is the one or two plain words before its number. Whether they belong together, and which way it went, is for the user to say in the form, so a draft has no direction and can't be saved before. A qualifier such as "up to" is not carried into a change or a range: the user reads the line. That is a decision, not an oversight: code that tried to confirm such a reading kept 2 of 23 real ones.
- What the fact already holds, or a ticked result stands for, is offered again only when the line holds that amount more often: "cut load time by 30% and costs by 30%" has two results. Beside one that the fact holds it is shown unticked, as code can't tell whether it is that one in other words.
- What isn't written is asked for and never suggested as a value. Skills from elsewhere in the record are offered as unticked boxes.
- Saving makes a new approved revision; the history stays. "Nothing to add" keeps the app from asking about those gaps of that fact again. "Skip" changes nothing.
- An achievement is not asked for dates: it has those of its job or project.
- The reading runs only on a model on the user's network (locality `local`), fallbacks included. Anything else is refused with a clear message.
- An attempt of a reading starts on no further line after an hour, so it doesn't hold up the other work of the app for long; Read again goes on with what is left.

**Not included:** proposals from other documents or the web, how/for-whom parts, asking dismissed gaps again (Edit on the record still changes everything).
