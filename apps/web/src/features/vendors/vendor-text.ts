import type { Vendor } from '@pm/types';
import { plural } from '@/lib/format';
import { MAINTENANCE_CATEGORY_LABEL, label } from '@/lib/labels';

/** "4.5 from 12 ratings", or "No ratings yet". */
export function ratingText(vendor: Pick<Vendor, 'rating_avg' | 'rating_count'>): string {
  const average = vendor.rating_avg === null || vendor.rating_avg === undefined ? Number.NaN : Number(vendor.rating_avg);
  if (!Number.isFinite(average) || vendor.rating_count <= 0) return 'No ratings yet';
  return `${average.toFixed(1)} from ${plural(vendor.rating_count, 'rating')}`;
}

/** The average on its own: "4.5 out of 5", or a dash when there are no ratings. */
export function averageText(vendor: Pick<Vendor, 'rating_avg' | 'rating_count'>): string {
  const average = vendor.rating_avg === null || vendor.rating_avg === undefined ? Number.NaN : Number(vendor.rating_avg);
  if (!Number.isFinite(average) || vendor.rating_count <= 0) return '–';
  return `${average.toFixed(1)} out of 5`;
}

/** The vendor's trades in words: "Plumbing, Water leakage". */
export function categoriesText(vendor: Pick<Vendor, 'categories'>): string {
  return vendor.categories.map((category) => label(MAINTENANCE_CATEGORY_LABEL, category)).join(', ');
}

/** GSTIN: 15 characters in the format the tax department issues. */
export const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const GSTIN_MESSAGE = 'Enter the 15-character GSTIN, for example 29ABCDE1234F1Z5.';

export function gstinError(value: string): string | null {
  const text = value.trim().toUpperCase();
  return text === '' || GSTIN_PATTERN.test(text) ? null : GSTIN_MESSAGE;
}
