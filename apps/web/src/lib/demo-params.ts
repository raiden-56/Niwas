import fs from 'node:fs';
import path from 'node:path';

/**
 * The record pages to write out for the read-only demo. Runs at build time only.
 *
 * A site published as plain files needs one page per record, decided when it is built. The ids
 * come from `demo-data/routes.json`, which the capture script writes next to the recorded answers.
 * A normal build returns nothing here, and record pages are rendered when they are asked for.
 */
export function demoParams(route: string): { id: string }[] {
  if (process.env.NEXT_PUBLIC_DEMO_MODE !== '1') return [];
  let ids: string[] = [];
  try {
    const routes = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'demo-data', 'routes.json'), 'utf8')) as Record<string, string[]>;
    ids = routes[route] ?? [];
  } catch {
    throw new Error('The demo build needs apps/web/demo-data. Create it with: npm run demo:capture');
  }
  // A static build refuses a record route with no pages at all, so an unused one is written.
  return ids.length > 0 ? ids.map((id) => ({ id })) : [{ id: 'none' }];
}
