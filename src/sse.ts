/**
 * An incremental `text/event-stream` reader, enough of the WHATWG algorithm for
 * MCP's Streamable HTTP: `data` lines joined with "\n", comments and `retry`
 * ignored, an event dispatched at a blank line. Chunks may split anywhere,
 * a CRLF pair included.
 */
export interface SseEvent {
  event: string;
  data: string;
  id: string | null;
}

export class SseReader {
  private buffer = "";
  private data: string[] = [];
  private event = "";
  private id: string | null = null;
  // A chunk that ended on "\r" may continue with the "\n" of the same CRLF.
  private pendingCr = false;

  push(chunk: string): SseEvent[] {
    let text = chunk;
    if (this.pendingCr && text.startsWith("\n")) text = text.slice(1);
    this.pendingCr = text.endsWith("\r");
    this.buffer += text;
    const events: SseEvent[] = [];
    const lines = this.buffer.split(/\r\n|\r|\n/);
    // The last piece has no terminator yet.
    this.buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (line === "") {
        // An event with no data lines is not dispatched (a priming event that
        // only sets `id` or `retry`, say).
        if (this.data.length > 0)
          events.push({ event: this.event || "message", data: this.data.join("\n"), id: this.id });
        this.data = [];
        this.event = "";
        continue;
      }
      if (line.startsWith(":")) continue;
      const colon = line.indexOf(":");
      const name = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (name === "data") this.data.push(value);
      else if (name === "event") this.event = value;
      else if (name === "id" && !value.includes("\0")) this.id = value;
    }
    return events;
  }
}
