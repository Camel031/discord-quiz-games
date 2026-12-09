import { REACTIONS_PER_SECOND, REACTION_BURST, REACTION_QUEUE_SIZE } from './limits.js';

/** Reaction per guess status, as in bot.py. */
export const REACTIONS = { correct: '✅', already: '😭', wrong: '❌' };

// Lower is dropped first when the queue is full.
const PRIORITY = { wrong: 0, already: 1, correct: 2 };

/**
 * The reaction queue is a plain object ({ tokens, at, items, pausedUntil }) so it can sit in
 * Durable Object storage between alarms. Every function takes the time as an argument.
 */
export function newReactionQueue(now) {
  return { tokens: REACTION_BURST, at: now, items: [], pausedUntil: 0 };
}

/** Add items ({ channelId, messageId, status }); over the size limit, drop the lowest-priority, oldest ones. */
export function enqueue(queue, items) {
  queue.items.push(...items);
  while (queue.items.length > REACTION_QUEUE_SIZE) {
    let drop = 0;
    for (let i = 1; i < queue.items.length; i += 1) {
      if ((PRIORITY[queue.items[i].status] ?? 0) < (PRIORITY[queue.items[drop].status] ?? 0)) drop = i;
    }
    queue.items.splice(drop, 1);
  }
}

function refill(queue, now) {
  if (now > queue.at) {
    queue.tokens = Math.min(REACTION_BURST, queue.tokens + ((now - queue.at) * REACTIONS_PER_SECOND) / 1000);
    queue.at = now;
  }
}

/** Take the items that may be sent now. nextAt is when to look again, or null when the queue is empty. */
export function takeReady(queue, now) {
  refill(queue, now);
  const ready = [];
  if (now >= queue.pausedUntil) {
    // The epsilon keeps a token that is short only by float rounding from waiting another millisecond.
    while (queue.items.length > 0 && queue.tokens >= 1 - 1e-9) {
      ready.push(queue.items.shift());
      queue.tokens -= 1;
    }
  }
  if (queue.items.length === 0) return { ready, nextAt: null };
  const needed = Math.max(0, 1 - queue.tokens);
  const tokenAt = now + Math.ceil((needed * 1000) / REACTIONS_PER_SECOND);
  return { ready, nextAt: Math.max(queue.pausedUntil, tokenAt) };
}

/** Put an item back at the front (Discord answered 429) and stop sending for retryAfterMs. */
export function retryLater(queue, item, now, retryAfterMs) {
  queue.items.unshift(item);
  queue.pausedUntil = now + retryAfterMs;
}

/**
 * Drop everything and stop sending for ms. For a 403 with missing access or permissions (the bot
 * may not react here) or a 429 without rate-limit headers: retrying would only add to the 401/403/429 count Discord keeps per
 * IP, and Workers share Cloudflare's IPs.
 */
export function blockFor(queue, now, ms) {
  queue.items = [];
  queue.pausedUntil = now + ms;
}
