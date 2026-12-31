# Visual design

Approved by the user on 2026-12-30. The tokens here are those of `apps/web/src/styles.scss`; change both together.

**Why.** The app worked, but buttons drowned the content, the right half of most pages stood empty, and every section
weighed the same. The goal is a look that is clean, modern and concise **without losing information**.

**Approaches.**

1. **Proof sheet (chosen, refined).** One sheet on a desk, with the state of each row written in its margin, as an
   editor marks a proof. The app is mostly reading lines and deciding about them, which is what a proof is for.
2. **Workbench.** A tool frame with a side rail, panels and cards. Refused: most pages are one column of rows, and cards
   would put a box around each.
3. **Quiet document.** A plain printed page with almost no colour or chrome. Refused: what waits for the user would be
   hard to find.

The user chose three things: the refined proof sheet, actions may be hidden but information may not, and dark
mode follows the device.

## The idea

One white sheet (`--paper`) on a cool blue-grey desk (`--desk`). The navigation stands on the desk, the page on the sheet.
The one bold element is the **highlighter**: only what needs the user is highlighted. What is settled goes quiet.

## Colour

`color-scheme: light dark`, and each token is a `light-dark()` pair, so the device picks the theme. There is no switch.
Colour means state or action, never decoration.

| Token | Light | Dark | Use |
|---|---|---|---|
| `--desk` | `#dfe6ec` | `#0d151d` | page background |
| `--paper` | `#ffffff` | `#16212c` | the sheet, fields, menus |
| `--raised` | `#f3f6f9` | `#1f2c39` | boxes on the sheet |
| `--ink` | `#14283a` | `#e3eaf0` | text |
| `--quiet` | `#4c6072` | `#a3b4c3` | secondary text |
| `--line` | `#d2dbe3` | `#2f3f4e` | hairlines, the borders of neutral buttons |
| `--field` | `#75889a` | `#6f8396` | form borders |
| `--action` | `#2f46c8` | `#a3b5ff` | links, the filled button, focus |
| `--on-action` | `#ffffff` | `#0d151d` | text on the filled button |
| `--in-use` | `#1c7348` | `#70cf9d` | done |
| `--waiting` | `#8a4f00` | `#f0b660` | needs the user |
| `--waiting-wash` | `#fff3d6` | `#4a3608` | the highlighter |
| `--problem` | `#a62639` | `#ff98a4` | wrong |
| `--print` | `#ffffff` | `#ffffff` | the resume preview, white in both themes |

In both themes text keeps at least 4.5:1 on the backgrounds it stands on (disabled controls aside), and `--field` at
least 3:1. The text field of a resume line is the exception to the second: it reads as the row's text, with no border or
a `--line` one until it is used.

## Type, space, shape

- **Commissioner**, from its `flar.css` files. Headings set `font-variation-settings: 'FLAR' 100`, which gives them a
  cut-letter shape.
- Sizes: `--step--1` 0.9rem (notes, marks), body 1rem, `--step-1` 1.15rem, `--step-2` 1.3rem, `--step-3` 2.1rem (page
  titles, 1.7rem on a phone).
- Spacing: `--space-1` to `--space-4` are 0.25, 0.5, 1 and 2rem.
- Corners: 6px on controls and boxes, 8px on menus, none on the sheet.
- Motion: none on load.

## Rows

The lists that are read line by line and decided about (the record, the analysis and the resume editor) are rows
(`shared/_rows.scss`): the state as a word in a 7.5rem margin, a rule beside the text, the text, and the actions at the
right. Hairlines stand between rows, and a 1px ink line under the name of the list, which starts where the text does.
Below 40rem the word moves above the text, and the actions go below it or, in the editor, to the top right. The record's
skills are compact while they have nothing to decide or to read: the word follows the name, and one in use has no rule.
The list of applications is a plain one, with each posting's state at its right, or below it on a phone.

**Status is never colour alone:** the word stays, and where there is a rule, so does its kind.

| Page | Solid | Dashed | Dotted | Double |
|---|---|---|---|---|
| Your record | in use (in `--line`) | waiting | rejected or retired (struck through) | |
| Application | met | partly met, open question | the other states | |
| Resume editor | approved | needs a look | not checked yet | ready |

A wider rule takes its width from the padding, so a change of state doesn't move the text. In the editor the column for
the actions keeps its width for the same reason.

## The highlighter

`.highlight` puts `--waiting-wash` behind a few words: the line of a fact that waits, the count of them, a posting that
asks for a decision or failed, a claim that the facts don't show, "This needs your decision", and the preview's warning
that the resume does not fit. It is never used for emphasis, headings or what is done.

## Buttons and menus

- **A filled button** is a next step: of a page or a form, of a row or block that waits, or the yes to a question.
  Neutral bordered ones for the rest, text alone (`.plain`) for small ones.
- **Visible on the row:** the decisions that a row waits for (Approve, Reject, the Edit that must come first).
- **In the `⋯` menu** (`app-row-menu`): what is rarely done to a row, a section or the resume as a whole (such as Edit,
  History, Stop using, Move, Remove, Leave out, Tailor again). Stopping the use of a fact, removing a line and retiring a
  model ask first (`app-confirm-button`).
- **Never in a menu or folded away:** a row's state, what is wrong with it, warnings, the note that says which model gets
  what (`app-model-note`), and the question that asks to send something to an outside model, with its buttons.
- In a table that scrolls, such as the models, the row's actions stay visible as text buttons: a menu would be cut off.

## Other pages

- **Forms:** short fields that belong together stand side by side (`.fields`), long hints are quiet text below, and
  groups are a hairline with their name (`fieldset`). On a phone the fields stand in one column; only short ones, such as
  From and To or those of a result, may stay side by side.
- **Fill the gaps:** one task at a time: where you are, the fact as it stands, the fields, and saving as the filled
  button.
- **Doubles:** one block for each group: what changes, what is not carried over, what happens, then Merge.
- **When a model on the network cannot do a task and an outside one could:** the question shows all that the outside
  model would get and names it, on the button too. Nothing of it moves into a menu.

## Forced colors

Forced-colors mode replaces colours and drops shadows. Where one of them is the only mark of a state (the current page in
both navigations, the page-size switch), a `@media (forced-colors: active)` rule gives it another.
