import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import type { EnvConfig } from '../../config/app.config';

/** Sentinel category meaning "all marketing email". */
export const UNSUB_ALL = 'all';

/**
 * Signs and verifies the one-click, no-login unsubscribe links carried in the
 * `List-Unsubscribe` header (RFC 8058). The token is an HMAC of
 * `userId:category` keyed by `UNSUBSCRIBE_SECRET`, so a recipient can opt out
 * straight from Gmail/Apple Mail without authenticating, and a link cannot be
 * forged or enumerated.
 */
@Injectable()
export class UnsubscribeService {
  private readonly secret: string;
  private readonly apiUrl: string;

  constructor(private readonly config: ConfigService<EnvConfig, true>) {
    this.secret = config.get('UNSUBSCRIBE_SECRET', { infer: true });
    this.apiUrl = config.get('API_URL', { infer: true });
  }

  sign(userId: string, category: string = UNSUB_ALL): string {
    return crypto
      .createHmac('sha256', this.secret)
      .update(`${userId}:${category}`)
      .digest('hex');
  }

  verify(userId: string, category: string, signature: string): boolean {
    const expected = this.sign(userId, category);
    if (expected.length !== signature.length) return false;
    try {
      return crypto.timingSafeEqual(
        Buffer.from(expected, 'hex'),
        Buffer.from(signature, 'hex'),
      );
    } catch {
      return false;
    }
  }

  /** Absolute one-click unsubscribe URL for a user (all marketing by default). */
  buildUrl(userId: string, category: string = UNSUB_ALL): string {
    const sig = this.sign(userId, category);
    const params = new URLSearchParams({ u: userId, c: category, sig });
    return `${this.apiUrl}/v1/unsubscribe?${params.toString()}`;
  }

  /**
   * The List-Unsubscribe headers every marketing/lifecycle email carries so the
   * mail client renders a native "Unsubscribe" button and one-click POST works.
   */
  buildHeaders(userId: string): Record<string, string> {
    const url = this.buildUrl(userId);
    return {
      'List-Unsubscribe': `<${url}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    };
  }
}
