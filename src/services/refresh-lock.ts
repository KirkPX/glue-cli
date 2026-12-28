import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { credentialsFilePath } from '../auth.js';
import { ConfigError } from '../errors.js';

const WAIT_MS = 2 * 60_000;
const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code ?? '';

/** Let a known, harmless filesystem outcome pass and rethrow anything else. */
const allow = (...codes: string[]) => (error: unknown) => {
  if (!codes.includes(codeOf(error))) throw error;
};

function processIsGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return codeOf(error) === 'ESRCH';
  }
}

async function release(lock: string, owner: string): Promise<void> {
  await unlink(path.join(lock, owner)).catch(allow('ENOENT'));
  // Another command may already hold the lock again, so its folder is not empty.
  await rmdir(lock).catch(allow('ENOENT', 'ENOTEMPTY', 'EEXIST', 'EPERM'));
}

/**
 * Lets one command at a time renew the saved sign-in. The lock is a folder holding a file named for
 * its owner. A rename puts both in place at once, so there is never a lock with no owner, and a lock
 * left by a command that died is cleared.
 */
export async function withRefreshLock<T>(work: () => Promise<T>): Promise<T> {
  const lock = `${credentialsFilePath()}.refresh-lock`;
  let candidate: string;
  try {
    await mkdir(path.dirname(lock), { recursive: true, mode: 0o700 });
    candidate = await mkdtemp(path.join(path.dirname(lock), '.refresh-'));
  } catch (error) {
    // A read-only home, as in some containers: nothing is saved there, so there is nothing to share.
    allow('EACCES', 'EPERM', 'EROFS')(error);
    return await work();
  }
  const owner = `${process.pid}-${randomUUID()}`;
  let held = false;
  try {
    await writeFile(path.join(candidate, owner), '', { mode: 0o600 });
    const deadline = Date.now() + WAIT_MS;
    while (!held) {
      try {
        await rename(candidate, lock);
        held = true;
      } catch (error) {
        allow('EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES')(error);
        const owners = await readdir(lock).catch((cause: unknown) => {
          allow('ENOENT')(cause);
          return [] as string[];
        });
        // Windows cannot rename over a folder, even an empty one.
        if (!owners.length) await rmdir(lock).catch(allow('ENOENT', 'ENOTEMPTY', 'EEXIST', 'EPERM'));
        for (const entry of owners) {
          if (processIsGone(Number.parseInt(entry, 10))) await release(lock, entry);
        }
        if (Date.now() >= deadline) {
          throw new ConfigError('Another glue command is still renewing the sign-in.', 'Wait for it to finish, then try again.');
        }
        await delay(50);
      }
    }
    return await work();
  } finally {
    if (held) await release(lock, owner);
    else await rm(candidate, { recursive: true, force: true });
  }
}
