/**
 * Plain Notion REST calls (docs/MODEL.md, *The Japan app and LifeOS in step*:
 * "the Notion client moves to core"): the token, Notion's version header, a
 * short gap between calls and a 429 waited out. No knowledge of what is read
 * or written; each module keeps its own rules (crm's never writes the
 * original CRM; travel's writes only its trip's sync database).
 */

export const NOTION_API = 'https://api.notion.com/v1';
export const NOTION_API_VERSION = '2025-09-03';
/** The phone's secure-store key for your Notion integration token (shared with crm's People source). */
export const NOTION_TOKEN_KEY = 'notion.token';

export class NotionHttpError extends Error {
  constructor(public status: number, public code: string | null, message: string) {
    super(message);
    this.name = 'NotionHttpError';
  }
}

export interface NotionHttp {
  request<T>(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<T>;
}

export function notionHttp(token: string, opts: { fetch?: typeof fetch; gapMs?: number; sleep?: (ms: number) => Promise<void> } = {}): NotionHttp {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const gap = opts.gapMs ?? 340;
  let last = 0;
  return {
    async request<T>(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<T> {
      for (let attempt = 0; ; attempt++) {
        const wait = last + gap - Date.now();
        if (wait > 0) await sleep(wait);
        last = Date.now();
        let r: Response;
        try {
          r = await (opts.fetch ?? ((i, n) => fetch(i, n)))(`${NOTION_API}${path}`, {
            method,
            headers: { Authorization: `Bearer ${token}`, 'Notion-Version': NOTION_API_VERSION, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
          });
        } catch {
          throw new NotionHttpError(0, 'offline', 'Notion can’t be reached right now');
        }
        if (r.status === 429 && attempt < 3) {
          const s = Number(r.headers?.get?.('retry-after'));
          await sleep((Number.isFinite(s) && s > 0 ? s : 1) * 1000);
          continue;
        }
        const json = (await r.json().catch(() => null)) as (T & { message?: string; code?: string }) | null;
        if (!r.ok) throw new NotionHttpError(r.status, json?.code ?? null, json?.message ?? `Notion answered ${r.status}`);
        return json as T;
      }
    },
  };
}
