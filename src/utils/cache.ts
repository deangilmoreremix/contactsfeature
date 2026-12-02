// Simple in-memory cache for AI operations
interface CacheEntry {
  data: any;
  timestamp: number;
  ttl: number; // Time to live in milliseconds
}

class AICache {
  private cache = new Map<string, CacheEntry>();
  private readonly DEFAULT_TTL = 30 * 60 * 1000; // 30 minutes

  set(key: string, data: any, ttl = this.DEFAULT_TTL): void {
    this.cache.set(key, {
      data,
      timestamp: Date.now(),
      ttl
    });
  }

  get(key: string): any | null {
    const entry = this.cache.get(key);
    if (!entry) return null;

    // Check if expired
    if (Date.now() - entry.timestamp > entry.ttl) {
      this.cache.delete(key);
      return null;
    }

    return entry.data;
  }

  clear(): void {
    this.cache.clear();
  }

  // Clean up expired entries
  cleanup(): void {
    const now = Date.now();
    for (const [key, entry] of this.cache.entries()) {
      if (now - entry.timestamp > entry.ttl) {
        this.cache.delete(key);
      }
    }
  }

  // FNV-1a hash of the full payload (unicode-safe; avoids collisions from truncated prefixes)
  private hash(value: unknown): string {
    const str = JSON.stringify(value) ?? '';
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = Math.imul(h2 + c, 0x85ebca6b) >>> 0;
    }
    return `${h1.toString(36)}${h2.toString(36)}${str.length.toString(36)}`;
  }

  // Generate cache key for email enhancement
  getEmailCacheKey(emailData: { to: string; subject: string; body: string }): string {
    return `email_${this.hash(emailData)}`;
  }

  // Generate cache key for SMS enhancement
  getSMSCacheKey(smsData: { to: string; message: string }): string {
    return `sms_${this.hash(smsData)}`;
  }

  // Generate cache key for call enhancement
  getCallCacheKey(callData: { to: string; notes?: string }): string {
    return `call_${this.hash(callData)}`;
  }

  // Generate cache key for AI Responses requests (full request, so different prompts never collide)
  getGPT51CacheKey(request: any): string {
    return `gpt51_${this.hash({
      input: request.input ?? '',
      instructions: request.instructions ?? '',
      effort: request.reasoning?.effort ?? 'none',
      tools: request.tools ?? null,
      maxTokens: request.max_output_tokens ?? null,
      prev: request.previous_response_id ?? null,
      web: !!request.webSearch
    })}`;
  }
}

export const aiCache = new AICache();

// Clean up cache periodically
setInterval(() => {
  aiCache.cleanup();
}, 5 * 60 * 1000); // Clean every 5 minutes