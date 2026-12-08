import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface StickerHistoryEntry {
  id: string;
  fileName: string;
  sha1: string;
  isAnimated: boolean;
  sourceName: string;
  createdAt: string;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const HISTORY_DIR = path.join(DATA_DIR, 'sticker_history');
const INDEX_PATH = path.join(HISTORY_DIR, 'index.json');
const MAX_STORED_STICKERS = 100;

function ensureHistoryDir(): void {
  if (!fs.existsSync(HISTORY_DIR)) {
    fs.mkdirSync(HISTORY_DIR, { recursive: true });
  }
}

class StickerHistoryStore {
  private entries: StickerHistoryEntry[] = [];

  constructor() {
    ensureHistoryDir();
    this.entries = this.load();
  }

  private load(): StickerHistoryEntry[] {
    try {
      if (!fs.existsSync(INDEX_PATH)) return [];
      const raw = fs.readFileSync(INDEX_PATH, 'utf-8');
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (item): item is StickerHistoryEntry =>
          Boolean(item?.id && item?.fileName && fs.existsSync(path.join(HISTORY_DIR, item.fileName)))
      );
    } catch {
      return [];
    }
  }

  private persist(): void {
    ensureHistoryDir();
    const tmpPath = path.join(HISTORY_DIR, `index.${Date.now()}.tmp.json`);
    fs.writeFileSync(tmpPath, JSON.stringify(this.entries, null, 2), 'utf-8');
    fs.renameSync(tmpPath, INDEX_PATH);
  }

  getCount(): number {
    return this.entries.length;
  }

  recordSticker(input: { webpBuffer: Buffer; isAnimated: boolean; sourceName?: string }): void {
    try {
      const { webpBuffer, isAnimated, sourceName } = input;
      if (!Buffer.isBuffer(webpBuffer) || webpBuffer.length < 32) return;
      if (
        webpBuffer.subarray(0, 4).toString('ascii') !== 'RIFF' ||
        webpBuffer.subarray(8, 12).toString('ascii') !== 'WEBP'
      ) {
        return;
      }

      const sha1 = crypto.createHash('sha1').update(webpBuffer).digest('hex');
      if (this.entries.some((e) => e.sha1 === sha1)) {
        return;
      }

      ensureHistoryDir();
      const id = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
      const fileName = `${id}.webp`;
      const fullPath = path.join(HISTORY_DIR, fileName);
      fs.writeFileSync(fullPath, webpBuffer);

      this.entries.push({
        id,
        fileName,
        sha1,
        isAnimated: Boolean(isAnimated),
        sourceName: (sourceName || 'Comunidade').trim(),
        createdAt: new Date().toISOString(),
      });

      while (this.entries.length > MAX_STORED_STICKERS) {
        const removed = this.entries.shift();
        if (removed) {
          const oldPath = path.join(HISTORY_DIR, removed.fileName);
          if (fs.existsSync(oldPath)) {
            fs.unlinkSync(oldPath);
          }
        }
      }

      this.persist();
    } catch {
      // Never break sticker delivery if history archiving hits a transient disk issue
    }
  }

  getRecent(limit: number): Array<StickerHistoryEntry & { readBuffer: () => Buffer | null }> {
    const safeLimit = Math.max(1, Math.min(50, Math.floor(limit || 10)));
    const slice = this.entries.slice(-safeLimit);
    return slice.map((entry) => ({
      ...entry,
      readBuffer: () => {
        try {
          const fullPath = path.join(HISTORY_DIR, entry.fileName);
          if (!fs.existsSync(fullPath)) return null;
          return fs.readFileSync(fullPath);
        } catch {
          return null;
        }
      },
    }));
  }

  clear(): number {
    const count = this.entries.length;
    for (const entry of this.entries) {
      try {
        const fullPath = path.join(HISTORY_DIR, entry.fileName);
        if (fs.existsSync(fullPath)) {
          fs.unlinkSync(fullPath);
        }
      } catch {
        // Ignore individual unlink failures
      }
    }
    this.entries = [];
    this.persist();
    return count;
  }
}

export const historyStore = new StickerHistoryStore();
