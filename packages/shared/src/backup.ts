import * as z from 'zod';

export const BackupRunDetails = z.object({
  file: z.string().optional(),
  sizeBytes: z.number().optional(),
  manifestSha256: z.string().optional(),
  error: z.string().optional(),
  counts: z.record(z.string(), z.number()).optional(),
  // what record-drill.sh was told about a restore drill
  note: z.string().optional(),
});
export type BackupRunDetails = z.infer<typeof BackupRunDetails>;

// Written by backup.sh in the same snapshot as the dump; read back by the restore check
export const BackupManifest = z.object({
  createdAt: z.string(),
  snapshotId: z.string(),
  migration: z.object({ drizzle: z.string(), pgboss: z.number() }),
  // rows per table
  counts: z.record(z.string(), z.number()),
  // stored_file id -> sha256
  storedFiles: z.record(z.string(), z.string()),
});
export type BackupManifest = z.infer<typeof BackupManifest>;
