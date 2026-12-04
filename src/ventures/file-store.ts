// file-store.ts — a business's own files: its business plans, pro formas and the like (ADR-097). They arrive filed from
// a chat (when the owner applies a proposal made from them, or keeps them on their own) or uploaded on the business's
// Files tab. Kept until archived, and archived rather than deleted, as the rest of a plan is. The same bytes are kept
// once per business. The server never parses an uploaded file here: it is only checked and stored.

import { createHash } from 'node:crypto';
import type { DbPool } from '../db/connection.js';
import { isUuid } from '../util/uuid.js';
import { VentureError } from './venture-error.js';
import { ChatFileError, checkFile, cleanName, formatOf, type FileFormat } from '../chat-files/file-format.js';

export const FILE_KINDS = ['business_plan', 'pro_forma', 'other'] as const;
export type VentureFileKind = (typeof FILE_KINDS)[number];

/** A file as the Files tab lists it: never its bytes. */
export interface VentureFile {
  id: string; nodeId: string; filename: string; format: FileFormat; kind: VentureFileKind; size: number; pages: number | null;
  uploadedFrom: 'chat' | 'projects'; proposalId: string | null; archivedAt: string | null; createdAt: string;
}

interface Row {
  id: string; node_id: string; filename: string; format: FileFormat; kind: VentureFileKind; size: number; pages: number | null;
  uploaded_from: 'chat' | 'projects'; proposal_id: string | null; archived_at: Date | null; created_at: Date;
}
const COLUMNS = 'id, node_id, filename, format, kind, octet_length(bytes)::int AS size, pages, uploaded_from, proposal_id, archived_at, created_at';
const file = (r: Row): VentureFile => ({
  id: r.id, nodeId: r.node_id, filename: r.filename, format: r.format, kind: r.kind, size: r.size, pages: r.pages,
  uploadedFrom: r.uploaded_from, proposalId: r.proposal_id, archivedAt: r.archived_at ? r.archived_at.toISOString() : null,
  createdAt: r.created_at.toISOString(),
});

function kindOf(v: unknown): VentureFileKind {
  if (v === undefined || v === null || v === '') return 'other';
  if (!(FILE_KINDS as readonly unknown[]).includes(v)) throw new VentureError(`kind must be one of ${FILE_KINDS.join(', ')}`);
  return v as VentureFileKind;
}

/** A ChatFileError from the shared checks, said as the Projects pages say things. */
function asVenture(err: unknown): never {
  if (err instanceof ChatFileError) throw new VentureError(err.message, err.kind === 'conflict' ? 'conflict' : err.kind === 'not_found' ? 'not_found' : 'invalid');
  throw err;
}

export class VentureFileStore {
  constructor(private readonly pool: DbPool) {}

  private async requireNode(nodeId: string, live = false): Promise<void> {
    if (!isUuid(nodeId)) throw new VentureError('A business id is required');
    const { rows } = await this.pool.query<{ archived_at: Date | null }>('SELECT archived_at FROM venture_nodes WHERE id = $1', [nodeId]);
    if (!rows[0]) throw new VentureError('No such business', 'not_found');
    if (live && rows[0].archived_at) throw new VentureError('Restore the business before adding files to it');
  }

  /** A business's files: business plans first, then pro formas, then the rest, newest first within each. */
  async list(nodeId: string, includeArchived = false): Promise<VentureFile[]> {
    await this.requireNode(nodeId);
    const { rows } = await this.pool.query<Row>(
      `SELECT ${COLUMNS} FROM venture_files WHERE node_id = $1 AND ($2 OR archived_at IS NULL)
       ORDER BY archived_at IS NOT NULL, CASE kind WHEN 'business_plan' THEN 0 WHEN 'pro_forma' THEN 1 ELSE 2 END, created_at DESC, id`,
      [nodeId, includeArchived]);
    return rows.map(file);
  }

  /** A file uploaded on the Files tab. The same bytes already kept by the business are a conflict, not a second copy. */
  async upload(nodeId: string, rawName: unknown, kind: unknown, bytes: Buffer): Promise<VentureFile> {
    await this.requireNode(nodeId, true);
    if (typeof rawName !== 'string') throw new VentureError('The file needs a name');
    let checked: { name: string; format: FileFormat };
    try {
      checked = checkFile(rawName, bytes);
    } catch (err) {
      asVenture(err);
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const made = await this.pool.query<Row>(
      `INSERT INTO venture_files (node_id, filename, format, kind, bytes, sha256, uploaded_from) VALUES ($1, $2, $3, $4, $5, $6, 'projects')
       ON CONFLICT (node_id, sha256) WHERE archived_at IS NULL DO NOTHING RETURNING ${COLUMNS}`,
      [nodeId, checked.name, checked.format, kindOf(kind), bytes, sha256]);
    if (!made.rows[0]) throw new VentureError('This business already keeps that file', 'conflict');
    return file(made.rows[0]);
  }

  /** A file's bytes, to download. */
  async download(fileId: string): Promise<{ filename: string; format: FileFormat; bytes: Buffer }> {
    if (!isUuid(fileId)) throw new VentureError('Bad file id');
    const { rows } = await this.pool.query<{ filename: string; format: FileFormat; bytes: Buffer }>('SELECT filename, format, bytes FROM venture_files WHERE id = $1', [fileId]);
    if (!rows[0]) throw new VentureError('No such file', 'not_found');
    return rows[0];
  }

  /** Rename a file or say what it is. A new name keeps the file's own extension, so it still says what it is. */
  async update(fileId: string, patch: { filename?: unknown; kind?: unknown }): Promise<VentureFile> {
    if (!isUuid(fileId)) throw new VentureError('Bad file id');
    const current = await this.pool.query<{ format: FileFormat }>('SELECT format FROM venture_files WHERE id = $1', [fileId]);
    if (!current.rows[0]) throw new VentureError('No such file', 'not_found');
    let filename: string | null = null;
    if (patch.filename !== undefined) {
      if (typeof patch.filename !== 'string') throw new VentureError('The name must be text');
      try {
        filename = cleanName(patch.filename);
      } catch (err) {
        asVenture(err);
      }
      if (formatOf(filename) !== current.rows[0].format) throw new VentureError(`Keep the .${current.rows[0].format} ending: it says what the file is`);
    }
    const kind = patch.kind === undefined ? null : kindOf(patch.kind);
    const { rows } = await this.pool.query<Row>(
      `UPDATE venture_files SET filename = coalesce($2, filename), kind = coalesce($3, kind), updated_at = now() WHERE id = $1 RETURNING ${COLUMNS}`,
      [fileId, filename, kind]);
    return file(rows[0]!);
  }

  async archive(fileId: string): Promise<VentureFile> {
    return this.setArchived(fileId, true);
  }

  /** Bring an archived file back; refused if the business has since kept the same file again. */
  async restore(fileId: string): Promise<VentureFile> {
    return this.setArchived(fileId, false);
  }

  private async setArchived(fileId: string, archived: boolean): Promise<VentureFile> {
    if (!isUuid(fileId)) throw new VentureError('Bad file id');
    try {
      const { rows } = await this.pool.query<Row>(
        `UPDATE venture_files SET archived_at = CASE WHEN $2 THEN now() ELSE NULL END, updated_at = now()
         WHERE id = $1 AND (archived_at IS NULL) = $2 RETURNING ${COLUMNS}`, [fileId, archived]);
      if (!rows[0]) throw new VentureError(archived ? 'That file is not in the list' : 'That file is not archived', 'not_found');
      return file(rows[0]);
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw new VentureError('The business already keeps the same file, so this one stays archived', 'conflict');
      throw err;
    }
  }
}
