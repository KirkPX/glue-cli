import { readConfig, writeConfig } from '../cli/config-store.js';
import { requireRenewalSetting, signInHint } from '../config.js';
import { request, extractSafeDetail } from '../client.js';
import { withRefreshLock } from './refresh-lock.js';
import { LoginError, NetworkError, TimeoutError } from '../errors.js';

const BUFFER_MS = 5 * 60_000;

/** When an access token expires, in milliseconds. 0 when it cannot be read, so it is renewed on first use. */
function expiryOf(token: string): number {
  try {
    const { exp } = JSON.parse(Buffer.from(token.split('.')[1], 'base64').toString());
    return Number.isFinite(exp) ? exp * 1000 : 0;
  } catch {
    return 0;
  }
}

export class TokenRefreshService {
  private refreshToken: string;
  private accessToken: string = '';
  private expiresAt: number = 0;

  /** `persist: false` proves a token works without saving it. */
  constructor(refreshToken: string, initialAccessToken?: string, private readonly opts: { persist?: boolean } = {}) {
    this.refreshToken = refreshToken;
    if (initialAccessToken) {
      this.accessToken = initialAccessToken;
      this.expiresAt = expiryOf(initialAccessToken);
    }
  }

  /**
   * Get a valid access token, refreshing if necessary
   * Returns current token if still valid (with 5 min buffer), otherwise refreshes
   */
  async getValidToken(): Promise<string> {
    // Check if current token is still valid (with 5 min buffer)
    if (this.accessToken && Date.now() < this.expiresAt - BUFFER_MS) {
      return this.accessToken;
    }

    if (this.opts.persist === false) return await this.refreshAccessToken();
    return await withRefreshLock(async () => {
      // Another command may have renewed this same sign-in while this one waited.
      const saved = readConfig();
      if (saved.accessToken && saved.refreshToken === this.refreshToken) {
        const expiresAt = expiryOf(saved.accessToken);
        if (Date.now() < expiresAt - BUFFER_MS) {
          this.accessToken = saved.accessToken;
          this.expiresAt = expiresAt;
          return this.accessToken;
        }
      }
      return await this.refreshAccessToken();
    });
  }

  /**
   * Force refresh the access token
   */
  private async refreshAccessToken(): Promise<string> {
    const apiKey = requireRenewalSetting();
    const base = process.env.GLUE_TOKEN_URL || 'https://securetoken.googleapis.com/v1/token';
    const tokenUrl = `${base}?key=${encodeURIComponent(apiKey)}`;
    const relogin = signInHint();

    let response: Response;
    try {
      response = await request(
        tokenUrl,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: this.refreshToken }).toString(),
        },
        { operation: 'Token refresh', retry: 'safe' },
      );
    } catch (error) {
      if (error instanceof TimeoutError || error instanceof NetworkError) throw error;
      throw new LoginError('Could not refresh the sign-in.', relogin);
    }

    const body = await response.text();
    if (!response.ok) {
      throw new LoginError(`Could not refresh the sign-in: ${extractSafeDetail(body).replaceAll(this.refreshToken, '****')}`, relogin);
    }

    let data: { id_token?: string; expires_in?: string | number; refresh_token?: string };
    try {
      data = JSON.parse(body);
    } catch {
      throw new LoginError('Could not refresh the sign-in: the reply was not JSON.', relogin);
    }
    if (!data?.id_token) throw new LoginError('Could not refresh the sign-in: the reply held no token.', relogin);
    this.accessToken = data.id_token;
    this.expiresAt = Date.now() + Number(data.expires_in) * 1000;

    // Update refresh token if it changed
    if (data.refresh_token && data.refresh_token !== this.refreshToken) {
      this.refreshToken = data.refresh_token;
    }

    // Persist refreshed tokens
    if (this.opts.persist !== false) {
      writeConfig({ accessToken: data.id_token, refreshToken: this.refreshToken });
    }

    return this.accessToken;
  }

  /**
   * Check if the current token is expired
   */
  isTokenExpired(): boolean {
    return Date.now() >= this.expiresAt;
  }

  /**
   * Get time until token expires (in milliseconds)
   */
  getTimeUntilExpiration(): number {
    return Math.max(0, this.expiresAt - Date.now());
  }

  /**
   * Get time until token expires (human readable)
   */
  getTimeUntilExpirationFormatted(): string {
    const ms = this.getTimeUntilExpiration();
    const minutes = Math.floor(ms / 60000);
    const hours = Math.floor(minutes / 60);

    if (hours > 0) {
      return `${hours}h ${minutes % 60}m`;
    }
    return `${minutes}m`;
  }
}
