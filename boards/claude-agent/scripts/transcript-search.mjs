// Searches the chat messages of stored transcripts (the sidebar's "In chats" search; local page only).
//
// A transcript is append-only JSONL and can be hundreds of megabytes, so each file's message text is extracted once
// and kept here, lowercased, keyed by path. A later search reads only the lines appended since the last one. A file
// that shrank was rewritten and is read again from the start.
import { open as openFile, stat } from "node:fs/promises";

const READ_CHUNK_BYTES = 8 * 1024 * 1024;
const cache = new Map(); // path -> { offset, pending: Buffer, text: string, busy: Promise | null }

async function readAppended(entry, file, extract) {
  const { size } = await stat(file);
  if (size < entry.offset) { entry.offset = 0; entry.pending = Buffer.alloc(0); entry.text = ""; }
  if (size === entry.offset) return;
  const handle = await openFile(file, "r");
  try {
    while (entry.offset < size) {
      const chunk = Buffer.alloc(Math.min(READ_CHUNK_BYTES, size - entry.offset));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, entry.offset);
      if (!bytesRead) break;
      entry.offset += bytesRead;
      // Decode only complete lines; a line still being written stays pending until its newline arrives.
      const buffer = entry.pending.length ? Buffer.concat([entry.pending, chunk.subarray(0, bytesRead)]) : chunk.subarray(0, bytesRead);
      const end = buffer.lastIndexOf(0x0a);
      if (end < 0) { entry.pending = Buffer.from(buffer); continue; }
      entry.pending = Buffer.from(buffer.subarray(end + 1));
      const parts = [];
      for (const line of buffer.toString("utf8", 0, end).split("\n")) {
        if (!line.trim()) continue;
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        for (const text of extract(message)) if (text) parts.push(text.toLowerCase());
      }
      if (parts.length) entry.text += `\n${parts.join("\n")}`;
    }
  } finally { await handle.close(); }
}

// Concurrent searches share one read of a file.
async function fileText(file, extract) {
  let entry = cache.get(file);
  if (!entry) { entry = { offset: 0, pending: Buffer.alloc(0), text: "", busy: null }; cache.set(file, entry); }
  while (entry.busy) await entry.busy.catch(() => {});
  entry.busy = readAppended(entry, file, extract).finally(() => { entry.busy = null; });
  try { await entry.busy; }
  catch (error) { cache.delete(file); throw error; }
  return entry.text;
}

// sources: [{ provider, id, file, extract(message) -> string[] }]. Returns the sources whose messages contain the
// query (case-insensitive). Files not among the sources are dropped from the cache: deleted or no longer listed.
export async function searchTranscripts(sources, query, isCancelled = () => false) {
  const needle = String(query).toLowerCase();
  const matches = [];
  for (const source of sources) {
    if (isCancelled()) return null;
    let text;
    try { text = await fileText(source.file, source.extract); } catch { continue; }
    if (text.includes(needle)) matches.push({ provider: source.provider, id: source.id });
  }
  const files = new Set(sources.map((source) => source.file));
  for (const file of cache.keys()) if (!files.has(file)) cache.delete(file);
  return matches;
}
