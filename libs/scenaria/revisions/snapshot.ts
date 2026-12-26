import { z } from 'zod';

export const SnapshotName = z.string().trim().min(1).max(160).regex(/^[^\p{Cc}]+$/u);
