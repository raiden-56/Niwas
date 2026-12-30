import type { DownloadUrl, FilePurpose, FileRef, UploadTarget } from '@pm/types';
import { api, ApiError, seg } from './api';

/**
 * File upload and download.
 *
 * Upload is three steps: ask for an upload URL, PUT the raw bytes to it with exactly the headers
 * the API returned (no Authorization header: the URL itself is signed), then mark it complete so
 * the server can check the bytes. Download asks for a short-lived signed URL each time.
 */

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const ALLOWED_TYPES = [...IMAGE_TYPES, 'application/pdf'] as const;

export interface FileRule {
  /** When true only photos are accepted (evidence of work must be an image). */
  imagesOnly?: boolean;
}

/** Returns a sentence explaining why the file cannot be uploaded, or null when it is acceptable. */
export function checkFile(file: File, rule: FileRule = {}): string | null {
  const allowed: readonly string[] = rule.imagesOnly ? IMAGE_TYPES : ALLOWED_TYPES;
  if (!allowed.includes(file.type)) {
    return rule.imagesOnly ? 'Choose a photo in JPEG, PNG or WebP format.' : 'Choose a JPEG, PNG or WebP image, or a PDF.';
  }
  if (file.size === 0) return 'This file is empty.';
  if (file.size > MAX_FILE_BYTES) return 'This file is larger than 10 MB.';
  return null;
}

/** Resolves a URL the API returned and refuses anything that is not plain http(s). */
function resolveHttpUrl(raw: string): URL | null {
  try {
    const url = new URL(raw, window.location.origin);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

function putBytes(url: string, headers: Record<string, string>, file: File, onProgress?: (fraction: number) => void, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) onProgress(event.loaded / event.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve();
        return;
      }
      let detail = 'The upload was not accepted. Try again.';
      let code = `HTTP_${xhr.status}`;
      try {
        const problem = JSON.parse(xhr.responseText) as { code?: string; detail?: string };
        if (problem.code) code = problem.code;
        if (problem.detail) detail = problem.detail;
      } catch {
        // Keep the generic wording.
      }
      reject(new ApiError({ status: xhr.status, code, detail }));
    };
    xhr.onerror = () => reject(new ApiError({ status: 0, code: 'NETWORK_ERROR', detail: 'The upload was interrupted. Check your connection and try again.' }));
    xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'));
    if (signal) {
      if (signal.aborted) {
        reject(new DOMException('Upload cancelled', 'AbortError'));
        return;
      }
      signal.addEventListener('abort', () => xhr.abort(), { once: true });
    }
    xhr.send(file);
  });
}

/** Uploads one file and returns its record once the server has accepted the bytes. */
export async function uploadFile(
  file: File,
  purpose: FilePurpose,
  options: { onProgress?: (fraction: number) => void; signal?: AbortSignal } = {},
): Promise<FileRef> {
  const target = await api.post<UploadTarget>(
    '/files/upload-url',
    { original_name: file.name.slice(0, 200), mime_type: file.type, size_bytes: file.size, purpose },
    { signal: options.signal },
  );

  const url = resolveHttpUrl(target.upload_url);
  if (!url || url.origin !== window.location.origin) {
    throw new ApiError({ status: 0, code: 'UPLOAD_URL_REJECTED', detail: 'The server returned an upload address this app will not use.' });
  }
  await putBytes(url.pathname + url.search, target.headers ?? {}, file, options.onProgress, options.signal);

  const ref = await api.post<FileRef>(`/files/${seg(target.file_id)}/complete`, undefined, { signal: options.signal });
  if (ref.status !== 'CLEAN') {
    throw new ApiError({ status: 422, code: 'FILE_NOT_CLEAN', detail: 'This file did not pass the safety check and was not kept.' });
  }
  return ref;
}

/** A short-lived signed URL (about five minutes) for showing or opening a file. */
export async function getDownloadUrl(fileId: string, signal?: AbortSignal): Promise<string> {
  const result = await api.get<DownloadUrl>(`/files/${seg(fileId)}/download-url`, { signal });
  const url = resolveHttpUrl(result.url);
  if (!url) throw new ApiError({ status: 0, code: 'DOWNLOAD_URL_REJECTED', detail: 'The server returned a file address this app will not open.' });
  return url.origin === window.location.origin ? url.pathname + url.search : url.href;
}

/**
 * Opens a file in a new tab. The tab is opened during the click (so it is not treated as a
 * pop-up), cut off from this page, and pointed at a freshly signed URL once that arrives.
 */
export async function openFile(fileId: string): Promise<void> {
  const tab = window.open('about:blank', '_blank');
  if (tab) tab.opener = null;
  try {
    const url = await getDownloadUrl(fileId);
    if (tab) tab.location.replace(url);
    else window.location.assign(url);
  } catch (error) {
    tab?.close();
    throw error;
  }
}

/**
 * Sends the browser to the payment gateway's checkout page. The address comes from the API;
 * only a plain http(s) address is followed.
 */
export function goToCheckout(checkoutUrl: string): void {
  const url = resolveHttpUrl(checkoutUrl);
  if (!url) throw new ApiError({ status: 0, code: 'CHECKOUT_URL_REJECTED', detail: 'The payment page address was not valid. No payment was started.' });
  window.location.assign(url.href);
}
