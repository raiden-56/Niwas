import { DEMO, DEMO_NOW } from './demo';

/**
 * The current time, in milliseconds.
 *
 * Everything that shows time relative to now ("due in 3 days", "2 hours ago", today's date) reads
 * it from here. In the read-only demo the clock stands still at the moment the sample data was
 * recorded, so those readings stay true to the data however much later the demo is opened.
 */
export function currentTime(): number {
  return DEMO && DEMO_NOW ? DEMO_NOW : Date.now();
}
