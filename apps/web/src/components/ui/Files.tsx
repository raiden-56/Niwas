'use client';

import type { FilePurpose, FileRef } from '@pm/types';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { errorMessage, isAbort } from '@/lib/api';
import { ALLOWED_TYPES, IMAGE_TYPES, checkFile, getDownloadUrl, openFile, uploadFile } from '@/lib/files';
import { formatBytes } from '@/lib/format';
import { useFieldError } from './Form';
import styles from './Files.module.css';

// -------------------------------------------------------------------------------------------------
// Uploading
// -------------------------------------------------------------------------------------------------

interface UploadItem {
  localId: number;
  name: string;
  size: number;
  /** A local preview for photos (a blob: URL, revoked when the item goes away). */
  preview: string | null;
  state: 'uploading' | 'checking' | 'done' | 'error';
  progress: number;
  error: string | null;
  ref: FileRef | null;
  controller: AbortController;
}

export interface FileUploaderProps {
  label: string;
  /** The API field these files fill (for example `before_file_ids`), so its errors appear here. */
  name: string;
  purpose: FilePurpose;
  /** The files that finished uploading and passed the server's check. */
  value: FileRef[];
  onChange: (files: FileRef[]) => void;
  hint?: ReactNode;
  /** At least one file must be uploaded before the form can be submitted. */
  required?: boolean;
  /** Only photos (JPEG, PNG, WebP). Otherwise PDFs are accepted too. */
  imagesOnly?: boolean;
  /** One file at most. */
  single?: boolean;
  maxFiles?: number;
}

/**
 * Picks files, checks type and size before sending anything, uploads each with visible progress,
 * and reports the finished ones. While an upload is running, or when a required upload is
 * missing, the enclosing form cannot be submitted and says why under this field.
 */
export function FileUploader({ label, name, purpose, value, onChange, hint, required, imagesOnly, single, maxFiles = 8 }: FileUploaderProps) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const nextId = useRef(1);
  const [items, setItems] = useState<UploadItem[]>([]);
  const [rejected, setRejected] = useState<string | null>(null);
  const valueRef = useRef(value);
  valueRef.current = value;
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const fieldError = useFieldError(name);

  const limit = single ? 1 : maxFiles;
  const busy = items.some((item) => item.state === 'uploading' || item.state === 'checking');
  const count = items.filter((item) => item.state !== 'error').length;

  // Blocks the form's submit, with a reason, through the browser's own validity mechanism.
  useEffect(() => {
    const message = busy ? 'Wait for the upload to finish.' : required && value.length === 0 ? (imagesOnly ? 'Add at least one photo.' : 'Add a file.') : '';
    inputRef.current?.setCustomValidity(message);
  }, [busy, required, value.length, imagesOnly]);

  // Stop uploads and release previews when the form goes away.
  useEffect(
    () => () => {
      for (const item of itemsRef.current) {
        item.controller.abort();
        if (item.preview) URL.revokeObjectURL(item.preview);
      }
    },
    [],
  );

  function patch(localId: number, change: Partial<UploadItem>) {
    setItems((previous) => previous.map((item) => (item.localId === localId ? { ...item, ...change } : item)));
  }

  async function start(file: File) {
    const localId = nextId.current++;
    const controller = new AbortController();
    const preview = (IMAGE_TYPES as readonly string[]).includes(file.type) ? URL.createObjectURL(file) : null;
    setItems((previous) => [...previous, { localId, name: file.name, size: file.size, preview, state: 'uploading', progress: 0, error: null, ref: null, controller }]);
    try {
      const ref = await uploadFile(file, purpose, {
        signal: controller.signal,
        onProgress: (fraction) => patch(localId, fraction >= 1 ? { progress: 1, state: 'checking' } : { progress: fraction }),
      });
      patch(localId, { state: 'done', progress: 1, ref });
      onChange([...valueRef.current, ref]);
    } catch (error) {
      if (isAbort(error)) return;
      patch(localId, { state: 'error', error: errorMessage(error) });
    }
  }

  function onPick(files: FileList | null) {
    if (!files || files.length === 0) return;
    setRejected(null);
    const problems: string[] = [];
    let room = limit - count;
    for (const file of Array.from(files)) {
      const problem = checkFile(file, { imagesOnly });
      if (problem) {
        problems.push(`${file.name}: ${problem}`);
        continue;
      }
      if (room <= 0) {
        problems.push(single ? 'Only one file can be attached here. Remove the current one first.' : `No more than ${limit} files can be attached here.`);
        break;
      }
      room--;
      void start(file);
    }
    if (problems.length > 0) setRejected(problems.join(' '));
    if (inputRef.current) inputRef.current.value = '';
  }

  function remove(item: UploadItem) {
    item.controller.abort();
    if (item.preview) URL.revokeObjectURL(item.preview);
    setItems((previous) => previous.filter((other) => other.localId !== item.localId));
    if (item.ref) onChange(valueRef.current.filter((file) => file.id !== item.ref!.id));
  }

  const accept = (imagesOnly ? IMAGE_TYPES : ALLOWED_TYPES).join(',');
  const shownError = fieldError ?? rejected ?? undefined;
  const describedBy = [hint ? `${id}-hint` : '', shownError ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined;

  return (
    <div className={styles.uploader}>
      <span className={styles.label} id={`${id}-label`}>
        {label}
        {required ? null : <span className={styles.optional}> (optional)</span>}
      </span>
      {hint ? (
        <p id={`${id}-hint`} className={styles.hint}>
          {hint}
        </p>
      ) : null}

      {items.length > 0 ? (
        <ul className={styles.items} aria-label={`${label}: files`}>
          {items.map((item) => (
            <li key={item.localId} className={styles.item}>
              {item.preview ? (
                // A local blob: preview of the person's own photo; no alt text beyond the name beside it.
                // eslint-disable-next-line @next/next/no-img-element
                <img src={item.preview} alt="" className={styles.preview} />
              ) : (
                <span className={styles.previewDoc} aria-hidden="true">
                  PDF
                </span>
              )}
              <div className={styles.itemText}>
                <span className={styles.itemName}>{item.name}</span>
                <span className={styles.itemMeta}>
                  {formatBytes(item.size)}
                  {' · '}
                  {item.state === 'uploading' ? `Uploading ${Math.round(item.progress * 100)}%` : null}
                  {item.state === 'checking' ? 'Checking the file…' : null}
                  {item.state === 'done' ? 'Ready' : null}
                  {item.state === 'error' ? <span className={styles.itemError}>Not uploaded. {item.error}</span> : null}
                </span>
                {item.state === 'uploading' ? <progress className={styles.progress} value={item.progress} max={1} aria-label={`Uploading ${item.name}`} /> : null}
              </div>
              <button type="button" className={styles.remove} onClick={() => remove(item)}>
                Remove<span className="visually-hidden"> {item.name}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <div className={styles.pick}>
        <input
          ref={inputRef}
          id={id}
          name={name}
          type="file"
          className={styles.input}
          accept={accept}
          multiple={!single}
          onChange={(event) => onPick(event.target.files)}
          aria-labelledby={`${id}-label ${id}-button`}
          aria-describedby={describedBy}
          aria-invalid={fieldError ? true : undefined}
        />
        <label htmlFor={id} id={`${id}-button`} className={styles.pickButton}>
          {imagesOnly ? (items.length > 0 ? 'Add another photo' : 'Add photo') : items.length > 0 ? 'Add another file' : 'Choose file'}
        </label>
        <span className={styles.rules}>{imagesOnly ? 'JPEG, PNG or WebP, up to 10 MB each.' : 'JPEG, PNG, WebP or PDF, up to 10 MB each.'}</span>
      </div>

      <p id={`${id}-error`} className={styles.error} role="alert">
        {shownError ?? ''}
      </p>
      <p className="visually-hidden" role="status">
        {busy ? 'Uploading.' : items.some((item) => item.state === 'done') ? `${value.length} ${value.length === 1 ? 'file' : 'files'} ready.` : ''}
      </p>
    </div>
  );
}

// -------------------------------------------------------------------------------------------------
// Showing
// -------------------------------------------------------------------------------------------------

/** Opens a stored file in a new tab, fetching a fresh signed URL at the moment of the click. */
export function FileOpenButton({ fileId, children, className }: { fileId: string; children: ReactNode; className?: string }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <button
        type="button"
        className={className ?? styles.linkButton}
        disabled={busy}
        onClick={() => {
          setError(null);
          setBusy(true);
          openFile(fileId)
            .catch((caught) => setError(errorMessage(caught)))
            .finally(() => setBusy(false));
        }}
      >
        {children}
      </button>
      {error ? (
        <span className={styles.openError} role="alert">
          {' '}
          {error}
        </span>
      ) : null}
    </>
  );
}

/**
 * A stored file: photos show as a thumbnail (loaded through a short-lived signed URL), other
 * files as a labelled tile. Either way, activating it opens the full file.
 */
export function FileTile({ file, caption, meta }: { file: FileRef; caption?: string | null; meta?: ReactNode }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const retried = useRef(false);
  const isImage = file.kind === 'IMAGE' && file.status === 'CLEAN';

  useEffect(() => {
    if (!isImage) return;
    const controller = new AbortController();
    getDownloadUrl(file.id, controller.signal)
      .then(setSrc)
      .catch((error) => {
        if (!isAbort(error)) setFailed(true);
      });
    return () => controller.abort();
  }, [file.id, isImage]);

  // The signed URL lasts about five minutes; if it has lapsed by the time the image is needed, sign once more.
  function onImageError() {
    if (retried.current) {
      setFailed(true);
      return;
    }
    retried.current = true;
    getDownloadUrl(file.id)
      .then(setSrc)
      .catch(() => setFailed(true));
  }

  const name = caption?.trim() || file.original_name;

  return (
    <figure className={styles.tile}>
      <FileOpenButton fileId={file.id} className={styles.tileButton}>
        {isImage && src && !failed ? (
          // The source is a signed same-origin URL from the API, so next/image's optimizer is not used.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={src} alt={name} className={styles.tileImage} loading="lazy" onError={onImageError} />
        ) : (
          <span className={styles.tileDoc}>
            <span className={styles.tileKind}>{file.kind === 'PDF' ? 'PDF' : file.kind === 'IMAGE' ? 'Photo' : 'File'}</span>
            <span className="visually-hidden">Open {name}</span>
          </span>
        )}
      </FileOpenButton>
      <figcaption className={styles.tileCaption}>
        <span className={styles.tileName}>{name}</span>
        {meta ? <span className={styles.tileMeta}>{meta}</span> : null}
      </figcaption>
    </figure>
  );
}

/** A wrapping grid of file tiles. */
export function FileGrid({ children }: { children: ReactNode }) {
  return <div className={styles.grid}>{children}</div>;
}
