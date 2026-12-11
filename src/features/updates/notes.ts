/**
 * Release notes arrive as Markdown (the version's CHANGELOG section). They are
 * shown as plain text with a little structure: headings, list items and
 * paragraphs. Nothing in them is ever turned into HTML or a link.
 */
/** `id`: the line's place in the notes (a stable key for showing them). */
export type NoteLine = { id: number } & (
  | { kind: "heading"; text: string }
  | { kind: "item"; depth: number; text: string }
  | { kind: "text"; text: string }
);

/** Markdown's inline marks removed: **bold**, _em_, `code`, [text](address). */
export function plain(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(^|[\s(])_([^_]+)_(?=[\s).,;:!?]|$)/g, "$1$2");
}

export function noteLines(notes: string): NoteLine[] {
  const lines: NoteLine[] = [];
  for (const raw of notes.split(/\r?\n/)) {
    if (raw.trim() === "") continue;
    const heading = /^#{1,6}\s+(.*)$/.exec(raw.trim());
    const item = /^(\s*)[-*]\s+(.*)$/.exec(raw);
    const id = lines.length;
    if (heading) {
      lines.push({ id, kind: "heading", text: plain(heading[1] ?? "") });
    } else if (item) {
      lines.push({
        id,
        kind: "item",
        depth: Math.floor((item[1] ?? "").length / 2),
        text: plain(item[2] ?? ""),
      });
    } else {
      lines.push({ id, kind: "text", text: plain(raw.trim()) });
    }
  }
  return lines;
}
