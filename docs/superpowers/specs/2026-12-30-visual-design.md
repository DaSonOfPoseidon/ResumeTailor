# Visual design

Approved by the user on 2026-12-30. The tokens here are those of `apps/web/src/styles.scss`; change both together.

**Why.** The app worked, but buttons drowned the content, the right half of most pages stood empty, and every section
weighed the same. The goal is a look that is clean, modern and concise **without losing information**.

**Approaches.**

1. **Proof sheet (chosen, refined).** One sheet on a desk, with the state of a row written beside it, as an editor marks
   a proof. The app is mostly reading lines and deciding about them, which is what a proof is for.
2. **Workbench.** A tool frame with a side rail, panels and cards. Refused: most pages are one column of rows, and cards
   would put a box around each.
3. **Quiet document.** A plain printed page with almost no colour or chrome. Refused: what waits for the user would be
   hard to find.

The user chose three things: the refined proof sheet, actions may be hidden but information may not, and dark mode
follows the device.

## The idea

A sheet (`--paper`) on a desk (`--desk`): the navigation stands on the desk, the page on the sheet. The one bold element
is the highlighter.

## Colour

`color-scheme: light dark`, and a colour that differs between the themes is a `light-dark()` pair, so the device picks.
There is no switch. Colour means state or action, never decoration.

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

In both themes text keeps at least 4.5:1 on the backgrounds it stands on (disabled controls aside), and the borders of
fields and lists to choose from (`--field`) at least 3:1.

**The known exception** is the text field of a resume line, which reads as the row's text until it is used. At rest it
has no border with a mouse (a dashed `--line` one where it can't be typed over) and a `--line` one, under 3:1, on a touch
screen.

## Type

- **Commissioner**, from its `flar.css` files. `h1` to `h3` set `font-variation-settings: 'FLAR' 100`, which gives them a
  cut-letter shape.
- Sizes: `--step--1` 0.9rem (notes, marks), body 1rem, `--step-1` 1.15rem, `--step-2` 1.3rem (section headings),
  `--step-3` 2.1rem (`h1`, 1.7rem on a phone).

## Status

**Status is never colour alone.** A row says its state in a word; colour and the rule beside the row only repeat it.
Where colour or a shadow is the only mark (the current page in both navigations, the page-size switch), forced-colors
mode gets another one.

## The highlighter

`.highlight` puts `--waiting-wash` behind a few words, only where something needs the user, such as the line of a fact
that waits or a claim that the facts don't show. It is never used for emphasis, headings or what is done.

## Buttons and menus

- **A filled button** (`.primary`) is a next step. No other button is filled: the rest have a thin border or are text
  alone.
- **The decisions that a row waits for**, such as Approve and Reject, stay on the row.
- **The `⋯` menu** (`app-row-menu`) holds what is rarely done, such as moving or removing a line, stopping the use of a
  fact, or writing the resume again.
- **Never in a menu or folded away:** a row's state, its problems and warnings, the note that says which model gets what
  (`app-model-note`), and the question that asks to send something to an outside model, with what would be sent and its
  buttons.
