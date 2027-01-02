---
title: "DrawIO Viewer"
audience: both
summary: "The DrawIO Viewer board: what it opens, and how an AI assistant reads and points at the diagram you have open."
editorId: "board"
---

# DrawIO Viewer

DrawIO Viewer is a Persephone **board** that opens diagrams.net / draw.io `.drawio` files. It
renders them fully offline — no internet, no diagrams.net — with tabs for the pages of the file,
wheel zoom and drag pan.

It is **read-only**: it never writes to the file. But it shares Persephone's content pipe with
the built-in editors, so the **DrawIO ↔ Text Editor switch** in the page toolbar is a live
round trip — edit the raw XML in Monaco, switch back, and the diagram redraws with your edits, on the page where you were.
**Ctrl+S** saves. That also means it opens a `.drawio` from anywhere Persephone can reach one:
a file on disk, one inside a `.zip`, an `http(s)` URL, or an encrypted file.

## What you can do

- **Browse pages** — a multi-page file shows its pages as tabs below the diagram. When there is no
  room for all, the button at the end opens a menu with them.
- **Zoom and pan** — the wheel zooms toward the cursor, dragging pans, double-click changes between
  all of the page and 100%. From the keyboard: `+` and `-` zoom, `0` shows all of the page, `1` is
  100%, and the arrows move it after a click on the diagram.
- **Copy** — the copy icon or `Ctrl+C` puts the current page on the clipboard as a PNG, ready to
  paste into a document or a chat.
- **Save as image** — the download icon offers **SVG** (vector, resolution-independent) or
  **PNG** (2×), written wherever you choose.
- **Open in Drawing Editor** — the pencil icon opens the page as an editable copy in Persephone's
  Drawing editor. It is a copy; your `.drawio` is untouched.

## What is not shown

Formulas (MathJax) stay as text, and pictures that the file only links to, among them some icons of
cloud services, stay empty: both would come from the internet. Links in a diagram can't be clicked.

## Asking an AI assistant about the diagram

The board publishes a live model of the open diagram to Persephone's agent layer, so an assistant
can read it and point at things in it.

This is worth knowing about, because a `.drawio` file is normally **unreadable from disk**:
draw.io compresses each page, so the file is mostly base64 blobs. The board has draw.io's own
decoder, so the assistant reads the real diagram — and it reads what you are *looking at*,
including edits you have not saved yet.

It can read the diagram as a **description** rather than as XML: the shapes in reading order,
which ones sit inside which container, and the arrows as "A → B: label". It can search the
labels across every page, and pull out one shape with everything attached to it.

It can also **look at the picture**. Plenty of diagrams have no words in them at all — an icon
layout, a wireframe, shapes and arrows. The assistant renders a page to an image and reads it
with its own vision, which is also what it should do when the answer depends on colour or
arrangement rather than on the words.

And it can **point**: ask *"where does billing write to the database?"* and it can switch to the
right page, zoom to that shape and draw a ring around it on screen, so you see what it means
instead of reading a description of where to look. A click on the diagram removes the ring. It can also ring one of the board's own
buttons when it is telling you which control to press.

### What it will not do

- **It cannot change the diagram.** The board never writes content back, so nothing the assistant
  does can modify the file. It gets images of the pages, and where it saves them is up to it.
- **It renders off screen.** Saving a picture of page 4 does not move you to page 4 — only the
  actions meant to point at something (switching pages, zooming, ringing a shape) change what
  you see.
