import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ZodError } from 'zod';
import { ArtworkDigestMismatch, MissingArtworkFile } from '../../../libs/scenaria/artwork/index.ts';
import { MigrationHistoryMismatch } from '../../../libs/scenaria/persistence/src/index.ts';
import { RevisionMissing } from '../../../libs/scenaria/revisions/index.ts';
import { backupPoint, RecoveryError, restorePoint, type PrivateStore } from './recovery.ts';

export function recoveryFailure(error: unknown) {
  if (error instanceof RecoveryError) return error.message;
  if (error instanceof MigrationHistoryMismatch) return 'Migration history mismatch. Check the release and recovery point';
  if (error instanceof MissingArtworkFile) return 'Missing artwork file. Check the artwork root and backup contents';
  if (error instanceof ArtworkDigestMismatch) return 'Artwork digest mismatch. Check the source or use a different point';
  if (error instanceof RevisionMissing) return 'Missing or inconsistent scene revision or artwork references';
  if (error instanceof ZodError || error instanceof SyntaxError) return 'Invalid recovery metadata or stored record';
  if (error instanceof Error && 'code' in error) {
    switch (error.code) {
      case 'ERR_SQLITE_ERROR': return 'SQLite operation failed. Check database integrity and sidecar access';
      case 'EACCES': case 'EPERM': return 'Access denied. Check local file and directory permissions';
      case 'ENOENT': return 'Local file or directory missing. Check the source and target paths';
      case 'ENOSPC': return 'Insufficient space for recovery files';
    }
  }
  return 'Recovery command failed. Check local storage and the recovery point';
}

// Run only with a dedicated bucket-scoped key. No default profile, credential
// discovery, endpoint overrides, public URLs or credentials in arguments.
export function r2(config: NodeJS.ProcessEnv): PrivateStore {
  const { R2_ACCOUNT, R2_BUCKET, R2_ACCESS_KEY, R2_SECRET_KEY, R2_PRIVATE } = config;
  if (!R2_ACCOUNT || !/^[a-f0-9]{32}$/.test(R2_ACCOUNT) || !R2_BUCKET
    || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(R2_BUCKET)
    || !R2_ACCESS_KEY || !R2_SECRET_KEY || R2_PRIVATE !== 'yes') {
    throw new RecoveryError('Missing or invalid private R2 configuration');
  }
  const args = ['--endpoint-url', `https://${R2_ACCOUNT}.r2.cloudflarestorage.com`,
    '--region', 'auto', '--no-cli-pager', 's3api'];
  const env = {
    PATH: '/usr/local/bin:/usr/bin:/bin', AWS_CONFIG_FILE: '/dev/null', AWS_SHARED_CREDENTIALS_FILE: '/dev/null',
    AWS_ACCESS_KEY_ID: R2_ACCESS_KEY, AWS_SECRET_ACCESS_KEY: R2_SECRET_KEY, AWS_EC2_METADATA_DISABLED: 'true',
    AWS_REQUEST_CHECKSUM_CALCULATION: 'when_required',
  };
  const transfer = async (op: string, key: string, ...tail: string[]) => {
    try {
      await promisify(execFile)('aws', [...args, op, '--bucket', R2_BUCKET, '--key', key, ...tail], { env });
    } catch {
      throw new RecoveryError('Private R2 transfer failed. Check AWS CLI, credentials, bucket access and object availability');
    }
  };
  return {
    put: (key, file) => transfer('put-object', key, '--body', file, '--if-none-match', '*'),
    get: (key, file) => transfer('get-object', key, file),
  };
}

if (import.meta.main) {
  process.umask(0o077);
  const [, , action, directory, point] = process.argv;
  try {
    if (action === 'backup' && directory && !point) {
      console.log(await backupPoint(directory, r2(process.env)));
    } else if (action === 'restore' && directory && point) {
      await restorePoint(point, directory, r2(process.env));
      console.log('Restore verified with jobs disabled');
    } else throw new RecoveryError('Expected backup DIRECTORY or restore DIRECTORY POINT_ID');
  } catch (error) {
    console.error(recoveryFailure(error) + '. Do not use partial output.');
    process.exitCode = 1;
  }
}
