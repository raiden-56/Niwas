import { createReadStream } from 'node:fs';
import { mkdir, open, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Body, Controller, Get, Global, HttpCode, Injectable, Module, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { DownloadUrl, FileRef, UploadTarget } from '@pm/types';
import { config } from '../../config.js';
import { Auth, Public, type AuthContext } from '../../shared/auth.js';
import { Db, Tx } from '../../shared/db.js';
import { AppError } from '../../shared/errors.js';
import { one } from '../../shared/http.js';
import { hmac, safeEqual, sha256, uuidv7 } from '../../shared/ids.js';
import { isStaff } from '../../shared/kernel.js';
import { RateLimiter } from '../../shared/rate-limit.js';
import { UuidPipe, parse, z } from '../../shared/validation.js';

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const UPLOAD_TTL_SECONDS = 15 * 60;
const DOWNLOAD_TTL_SECONDS = 5 * 60;

const UploadBody = z.object({
  original_name: z.string().trim().min(1).max(255),
  mime_type: z.string().trim().toLowerCase(),
  size_bytes: z.number().int().positive(),
  purpose: z.enum(['MAINTENANCE', 'PAYMENT_PROOF', 'VENDOR_INVOICE', 'QUOTATION', 'DOCUMENT', 'OTHER']),
});

const FILE_REF = 'id, original_name, mime_type, size_bytes, kind, status';

/** Does the content start the way a file of this type must? Stops a renamed file passing as an image. */
function matchesType(mime: string, head: Buffer): boolean {
  switch (mime) {
    case 'image/jpeg':
      return head.length > 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
    case 'image/png':
      return head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case 'image/webp':
      return head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP';
    case 'application/pdf':
      return head.subarray(0, 5).toString('latin1') === '%PDF-';
    default:
      return false;
  }
}

/** Keeps the name readable but harmless: no path parts, no control characters. */
function safeName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? 'file';
  return base.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '_').slice(0, 200) || 'file';
}

@Injectable()
export class FilesService {
  constructor(private readonly db: Db) {}

  private sign(purpose: 'upload' | 'download', fileId: string, orgId: string, expires: number): string {
    return hmac(config().fileUrlSecret, `${purpose}:${fileId}:${orgId}:${expires}`);
  }

  /** A signed, expiring, same-origin URL for one file and one purpose. */
  signedUrl(purpose: 'upload' | 'download', fileId: string, orgId: string, ttlSeconds: number): { url: string; expiresAt: Date } {
    const expires = Math.floor(Date.now() / 1000) + ttlSeconds;
    const token = `${expires}.${orgId}.${this.sign(purpose, fileId, orgId, expires)}`;
    return { url: `/api/v1/files/${fileId}/content?token=${token}`, expiresAt: new Date(expires * 1000) };
  }

  /** Returns the organization a valid token was issued for; throws 404 for anything else. */
  verifyToken(purpose: 'upload' | 'download', fileId: string, token: unknown): string {
    const parts = typeof token === 'string' ? token.split('.') : [];
    const [expires, orgId, signature] = parts;
    const valid =
      parts.length === 3 &&
      /^\d+$/.test(expires) &&
      Number(expires) >= Math.floor(Date.now() / 1000) &&
      safeEqual(signature, this.sign(purpose, fileId, orgId, Number(expires)));
    if (!valid) throw AppError.notFound('File');
    return orgId;
  }

  diskPath(objectKey: string): string {
    return join(config().fileStorageDir, ...objectKey.split('/'));
  }

  /**
   * For other modules: confirms a file can be attached to a record. It must be in this
   * organization, fully uploaded and checked, and uploaded by the caller unless the caller is staff.
   */
  async requireClean(tx: Tx, auth: AuthContext, fileId: string, opts: { image?: boolean } = {}): Promise<FileRef> {
    const file = await tx.one<FileRef & { uploaded_by: string }>(`SELECT ${FILE_REF}, uploaded_by FROM files WHERE id = $1`, [fileId]);
    if (!file || (file.uploaded_by !== auth.userId && !isStaff(auth))) throw AppError.unprocessable('FILE_NOT_FOUND', 'One of the files could not be found.');
    if (file.status !== 'CLEAN') throw AppError.unprocessable('FILE_NOT_CLEAN', 'One of the files has not finished uploading or was rejected.');
    if (opts.image && file.kind !== 'IMAGE') throw AppError.unprocessable('FILE_TYPE_NOT_ALLOWED', 'A photo is required here.');
    const { uploaded_by: _uploadedBy, ...ref } = file;
    return ref;
  }

  /** Staff may open any file of the organization; tenants and vendors only what belongs to their work. */
  async canRead(tx: Tx, auth: AuthContext, fileId: string): Promise<boolean> {
    if (isStaff(auth)) return true;
    const row = await tx.one(
      `SELECT 1 FROM files f
       WHERE f.id = $1 AND (
         f.uploaded_by = $2
         OR ($3 = 'TENANT' AND EXISTS (
              SELECT 1 FROM maintenance_attachments ma
              JOIN maintenance_requests mr ON mr.id = ma.maintenance_request_id
              JOIN tenants t ON t.id = mr.tenant_id
              WHERE ma.file_id = f.id AND t.user_id = $2 AND ma.stage <> 'INVOICE'))
         OR ($3 = 'VENDOR' AND EXISTS (
              SELECT 1 FROM maintenance_attachments ma
              JOIN vendors v ON v.user_id = $2
              WHERE ma.file_id = f.id AND ma.stage <> 'INVOICE'
                -- Vendors invited to the same request must not see each other's uploads.
                AND NOT EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = f.uploaded_by AND ur.organization_id = app_org() AND ur.role = 'VENDOR')
                AND (
                EXISTS (SELECT 1 FROM quotation_requests qr WHERE qr.maintenance_request_id = ma.maintenance_request_id AND qr.vendor_id = v.id)
                OR EXISTS (SELECT 1 FROM work_orders wo WHERE wo.maintenance_request_id = ma.maintenance_request_id AND wo.vendor_id = v.id))))
       )`,
      [fileId, auth.userId, auth.role],
    );
    return !!row;
  }
}

@Controller('files')
export class FilesController {
  constructor(
    private readonly db: Db,
    private readonly files: FilesService,
    private readonly limiter: RateLimiter,
  ) {}

  @Post('upload-url')
  @HttpCode(200)
  async uploadUrl(@Auth() auth: AuthContext, @Body() body: unknown) {
    const input = parse(UploadBody, body);
    if (!ALLOWED_MIME_TYPES.includes(input.mime_type)) {
      throw AppError.unprocessable('FILE_TYPE_NOT_ALLOWED', 'Upload a JPEG, PNG or WebP image, or a PDF.');
    }
    if (input.size_bytes > MAX_FILE_BYTES) throw AppError.unprocessable('FILE_TOO_LARGE', 'Files can be at most 10 MB.');
    this.limiter.hit(`upload:${auth.userId}`, 60, 60 * 60_000, 'Too many uploads. Try again later.');

    const id = uuidv7();
    const now = new Date();
    const objectKey = `org/${auth.orgId}/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${id}`;
    await this.db.tx(auth, (tx) =>
      tx.exec(
        `INSERT INTO files (id, organization_id, object_key, original_name, mime_type, size_bytes, kind, purpose, uploaded_by)
         VALUES ($1, app_org(), $2, $3, $4, $5, $6, $7, $8)`,
        [id, objectKey, safeName(input.original_name), input.mime_type, input.size_bytes, input.mime_type === 'application/pdf' ? 'PDF' : 'IMAGE', input.purpose, auth.userId],
      ),
    );
    const { url, expiresAt } = this.files.signedUrl('upload', id, auth.orgId, UPLOAD_TTL_SECONDS);
    const target: UploadTarget = { file_id: id, upload_url: url, method: 'PUT', headers: { 'Content-Type': input.mime_type }, expires_at: expiresAt.toISOString() };
    return one(target);
  }

  /** Receives the bytes. Authorized by the signed URL, like a pre-signed object-store upload. */
  @Public()
  @Put(':id/content')
  @HttpCode(204)
  async upload(@Param('id', UuidPipe) id: string, @Query('token') token: unknown, @Req() req: any) {
    const orgId = this.files.verifyToken('upload', id, token);
    const body: unknown = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0) throw AppError.unprocessable('FILE_TYPE_NOT_ALLOWED', 'Send the file bytes with the declared Content-Type.');

    await this.db.tx({ orgId }, async (tx) => {
      const file = await tx.one<any>('SELECT object_key, mime_type, size_bytes, status FROM files WHERE id = $1 FOR UPDATE', [id]);
      if (!file || file.status !== 'PENDING_UPLOAD') throw AppError.notFound('File');
      const contentType = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
      if (contentType !== file.mime_type) throw AppError.unprocessable('FILE_TYPE_NOT_ALLOWED', 'The Content-Type does not match the declared type.');
      if (body.length !== file.size_bytes || body.length > MAX_FILE_BYTES) {
        throw AppError.unprocessable('FILE_SIZE_MISMATCH', 'The uploaded size does not match the declared size.');
      }
      const path = this.files.diskPath(file.object_key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, body, { mode: 0o600 });
      await tx.exec('UPDATE files SET checksum_sha256 = $2 WHERE id = $1', [id, sha256(body)]);
    });
  }

  @Post(':id/complete')
  @HttpCode(200)
  async complete(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string) {
    const result = await this.db.tx(auth, async (tx) => {
      const file = await tx.one<any>('SELECT object_key, mime_type, status, uploaded_by FROM files WHERE id = $1 FOR UPDATE', [id]);
      if (!file || file.uploaded_by !== auth.userId) throw AppError.notFound('File');
      if (file.status === 'PENDING_UPLOAD') {
        const path = this.files.diskPath(file.object_key);
        const exists = await stat(path).catch(() => null);
        if (!exists) throw AppError.conflict('FILE_NOT_UPLOADED', 'Upload the file before completing it.');
        const handle = await open(path, 'r');
        const head = Buffer.alloc(16);
        await handle.read(head, 0, 16, 0);
        await handle.close();
        // A malware scanner belongs here before a file is marked CLEAN; this build has only the type check.
        const clean = matchesType(file.mime_type, head);
        await tx.exec('UPDATE files SET status = $2, reject_reason = $3, scanned_at = now() WHERE id = $1', [
          id,
          clean ? 'CLEAN' : 'REJECTED',
          clean ? null : 'Content does not match the declared type',
        ]);
      }
      return tx.one<FileRef>(`SELECT ${FILE_REF} FROM files WHERE id = $1`, [id]);
    });
    if (result!.status !== 'CLEAN') throw AppError.unprocessable('FILE_NOT_CLEAN', 'This file was rejected: its content does not match its type.');
    return one(result!);
  }

  @Get(':id/download-url')
  async downloadUrl(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string) {
    await this.db.tx(auth, async (tx) => {
      const file = await tx.one<{ status: string }>('SELECT status FROM files WHERE id = $1', [id]);
      if (!file || file.status !== 'CLEAN' || !(await this.files.canRead(tx, auth, id))) throw AppError.notFound('File');
    });
    const { url, expiresAt } = this.files.signedUrl('download', id, auth.orgId, DOWNLOAD_TTL_SECONDS);
    const result: DownloadUrl = { url, expires_at: expiresAt.toISOString() };
    return one(result);
  }

  @Public()
  @Get(':id/content')
  async download(@Param('id', UuidPipe) id: string, @Query('token') token: unknown, @Res() res: any) {
    const orgId = this.files.verifyToken('download', id, token);
    const file = await this.db.tx({ orgId }, (tx) =>
      tx.one<any>(`SELECT object_key, original_name, mime_type, size_bytes FROM files WHERE id = $1 AND status = 'CLEAN'`, [id]),
    );
    if (!file) throw AppError.notFound('File');
    res.set({
      'Content-Type': file.mime_type,
      'Content-Length': String(file.size_bytes),
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(file.original_name)}`,
      'Cache-Control': 'private, max-age=300',
      'X-Content-Type-Options': 'nosniff',
      // Whatever the bytes are, the browser may not run them.
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    });
    createReadStream(this.files.diskPath(file.object_key))
      .on('error', () => res.destroy())
      .pipe(res);
  }
}

@Global()
@Module({ controllers: [FilesController], providers: [FilesService], exports: [FilesService] })
export class FilesModule {}
