import type { DataAdapter } from 'obsidian';
import { parseEventLine, serializeEventLine, type ReweaveEvent } from '../domain/events';

type Adapter = Pick<DataAdapter, 'exists' | 'read' | 'write' | 'mkdir' | 'list'> &
  Partial<Pick<DataAdapter, 'append'>>;

export type AppendResult = { ok: true; path: string; event: ReweaveEvent } | { ok: false; error: string; event: ReweaveEvent };

export class SessionStore {
  private readonly root: string;
  private readonly pending = new Map<string, Promise<AppendResult>>();

  constructor(private adapter: Adapter, pluginDir: string) {
    this.root = pluginDir + '/reviews';
  }

  appendEvent(sessionId: string, event: ReweaveEvent): Promise<AppendResult> {
    const previous = this.pending.get(sessionId) ?? Promise.resolve();
    const task = previous.then(async (): Promise<AppendResult> => {
      try {
        if (sessionId !== event.sessionId) throw new Error('Session ID mismatch');
        const line = serializeEventLine(event) + '\n';
        const year = this.root + '/' + event.ts.slice(0, 4);
        const month = year + '/' + event.ts.slice(5, 7);
        for (const dir of [this.root, year, month]) await this.ensureDirectory(dir);
        const path = month + '/' + sessionId + '.jsonl';
        const existing = await this.adapter.exists(path) ? await this.adapter.read(path) : '';
        // Separate a torn final record from the first successful retry.
        const suffix = existing && !existing.endsWith('\n') ? '\n' + line : line;
        if (this.adapter.append) await this.adapter.append(path, suffix);
        else await this.adapter.write(path, existing + suffix);
        return { ok: true, path, event };
      } catch (error) {
        return { ok: false, error: String(error), event };
      }
    }).finally(() => {
      if (this.pending.get(sessionId) === task) this.pending.delete(sessionId);
    });
    this.pending.set(sessionId, task);
    return task;
  }

  private async ensureDirectory(path: string) {
    if (await this.adapter.exists(path)) return;
    try {
      await this.adapter.mkdir(path);
    } catch (error) {
      // Another session may have created this directory concurrently.
      if (!await this.adapter.exists(path)) throw error;
    }
  }

  async loadAllEvents() {
    await Promise.all(this.pending.values());
    const events: ReweaveEvent[] = [];
    const malformedLines: { path: string; lineNumber: number; raw: string }[] = [];
    const paths: string[] = [];
    const scan = async (dir: string) => {
      const { files, folders } = await this.adapter.list(dir);
      paths.push(...files.filter(file => /\.jsonl$/i.test(file)));
      for (const folder of folders) await scan(folder);
    };
    if (await this.adapter.exists(this.root)) await scan(this.root);
    for (const path of paths.sort()) {
      const lines = (await this.adapter.read(path)).split(/\r?\n/);
      if (lines[lines.length - 1] === '') lines.pop();
      lines.forEach((raw, index) => {
        try {
          events.push(parseEventLine(raw));
        } catch {
          malformedLines.push({ path, lineNumber: index + 1, raw });
        }
      });
    }
    return { events, malformedLines };
  }
}
