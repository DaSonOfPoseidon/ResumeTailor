// Resume, version 2. A change of this file needs a new version number (apps/api/src/render/template-sync.ts).
// All text comes from data.json and is shown as it is: a string is never read as markup.

#let data = json("data.json")

#set document(title: data.name + " - Resume", author: data.name)
#set page(paper: "us-letter", margin: 0.5in)
#set text(font: "EB Garamond", size: 10pt, fallback: false, hyphenate: false, lang: "en")
#set par(leading: 0.5em, spacing: 0.5em)
#set block(spacing: 0.5em)
#set list(marker: [•], indent: 0.4em, body-indent: 0.5em, spacing: 0.5em)

// where a part of the document ends, for the overflow report
// (no space before a label, or it would be shown)
#let mark(section, unit) = [#metadata((section: section, unit: unit))<rt>]

// a link looks as the text would without it
#let linked(url, body) = if url == none { body } else { link(url, body) }

#block(below: 0.6em, text(size: 20pt, weight: "bold", data.name))
#if data.contacts.len() > 0 {
  block(data.contacts.map(contact => linked(contact.link, [#contact.text])).join([ | ]))
}
#line(length: 100%, stroke: 0.8pt)

#let row(section, left, right) = grid(
  columns: (1fr, auto),
  column-gutter: 1em,
  [#left#mark(section, none)],
  [#right],
)

#let show-block(section, part) = {
  if part.type == "head" {
    block(above: 0.8em, sticky: true, {
      set text(weight: "bold")
      row(section, linked(part.link, part.left), part.right)
    })
  } else if part.type == "sub" {
    // a title that follows another under the same organisation gets 3pt more over it
    block(above: if part.further { 0.5em + 3pt } else { 0.5em }, sticky: true, {
      set text(style: "italic")
      row(section, linked(part.link, part.left), part.right)
    })
  } else if part.type == "text" {
    block[#part.text#mark(section, part.id)]
  } else if part.type == "list" {
    list(..part.items.map(item => [#item.text#mark(section, item.id)]))
  } else if part.type == "skills" {
    block({
      if part.label != none [#strong(linked(part.link, part.label + ":")) ]
      part.items.map(item => [#item.text#mark(section, item.id)]).join([; ])
    })
  }
}

#for section in data.sections {
  block(above: 1em, below: 0.6em, sticky: true, {
    block(below: 0.3em, [#text(weight: "bold", size: 11pt, section.heading)#mark(section.id, none)])
    line(length: 100%, stroke: 0.4pt)
  })
  for part in section.blocks {
    show-block(section.id, part)
  }
}

#context [#metadata((pages: counter(page).final().first()))<rt>]
