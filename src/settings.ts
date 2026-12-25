import { checkAi } from './ai.ts';
import type { Config } from './config.ts';
import { AppError } from './errors.ts';
import type { Store } from './store.ts';

/** Keys of other platforms: what was saved on the dashboard, otherwise what the environment has. Read on every use, so a change works right away. */
export class Settings {
  private config: Config;
  private store: Store;
  constructor(config: Config, store: Store) { this.config = config; this.store = store; }

  private saved() { return this.store.setting('cloudflare') as { accountId: string; token: string } | null; }
  get ai(): Config['ai'] { return { ...this.config.ai, ...this.saved() }; }

  /** For the dashboard. Keys are never sent back, only their last characters. */
  present() {
    const { accountId, token } = this.ai;
    const ready = Boolean(accountId && token);
    return { cloudflare: {
      account_id: accountId, api_token: token ? `…${token.length >= 12 ? token.slice(-4) : ''}` : null,
      ready, source: this.saved() ? 'dashboard' : ready ? 'env' : null,
    } };
  }

  /** Tried on Cloudflare first, so a wrong token is noticed here and not at the next thumbnail. */
  async saveCloudflare(input: { account_id: string; api_token?: string }) {
    const token = input.api_token ?? this.ai.token;
    if (!token) throw new AppError(422, 'Enter the Cloudflare API token');
    const next = { accountId: input.account_id, token };
    await checkAi({ ...this.config.ai, ...next });
    this.store.saveSetting('cloudflare', next);
  }

  /** Back to the environment, or to nothing. */
  removeCloudflare() { this.store.removeSetting('cloudflare'); }
}
