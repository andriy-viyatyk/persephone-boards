---
title: "PowerPoint Viewer"
audience: both
summary: "The PowerPoint Viewer board: what it opens, and how an AI assistant reads the deck you have open."
editorId: "board"
---

# PowerPoint Viewer

PowerPoint Viewer is a Persephone **board** that opens `.pptx` decks, offline.

- **The slides** are below each other at the right. The arrow keys, Page Up, Page Down, Home and End
  go from one to the next, and so do the arrows in the toolbar.
- **The list at the left** has a small picture of every slide. A slide that is hidden in the slide
  show is paler, and its number is struck out. Drag the line beside the list to make it wider.
- **Speaker notes** are below the slide. The last button of the toolbar hides them. A deck without
  notes has no such panel.
- **Zoom:** a whole slide, the whole width, or a size in percent. Ctrl and the mouse wheel work too.
- **Find** with Ctrl+F. It searches the slides, not the notes.

It is **read-only**. Nothing you do in the board changes the deck. To edit one, switch to another
editor from the page toolbar. **Reload** in the page toolbar reads the file again and keeps the slide.

It opens a `.pptx` from anywhere Persephone can reach one: a file on disk, a deck inside a `.zip`,
or an `http(s)` URL.

Legacy `.ppt` files — the old binary PowerPoint format — are not supported.

## Letting an assistant read the deck

This is the part worth knowing about. With a deck open, you can simply ask your AI assistant about
it — "summarise this deck", "what's in the budget table?", "what am I meant to say on slide 4?" —
and it reads the deck **directly from the page you are looking at**.

There is no conversion step, no export, and no upload: the deck is already parsed inside the
board, and the assistant reads it there. Nothing is sent anywhere.

A few things follow from that:

- **It reads the slides in the order you see them.** Slides are canvases, and the shapes on them
  are stored in the order they were drawn, not the order they are read. The board sorts them back
  into visual order, so a footnote never gets read before the headline.
- **It reads your speaker notes.** These are not on the slides — they are the script — and they
  are often the clearest statement of what a deck actually means. The assistant reads them along
  with the slides.
- **It reads charts as numbers, not pictures.** A chart's real series and values come from the
  deck's own data, so the assistant quotes exact figures instead of guessing from the axis.
- **It can tell you where something is.** Ask where a topic comes up and it searches every slide
  *and* the notes, then answers with slide numbers.
- **It can point at things.** Ask it to show you a phrase and it scrolls your view to that slide
  and highlights it for a moment.
- **It can look at your diagrams.** A diagram, screenshot or SmartArt graphic is a picture, and
  words cannot describe what is inside it — so the assistant pulls the picture out and looks at it
  directly.
- **It can save pieces for you.** The deck as Markdown or plain text, or any of its pictures,
  written wherever you ask.

## What looks different from PowerPoint

Texts, tables, pictures, shapes and charts are drawn from the deck. Without PowerPoint some things
are simpler: there are no animations, shadows or 3D effects, a font that isn't installed is replaced,
and a line may break at another word. A picture or diagram that can't be drawn is a grey box that
says so.

## For agents

The model and every method are documented in
[PowerPoint Viewer for agents](./agent.md).
