import { chmodSync, existsSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir, db } from './db.js';
import { toDay } from './util.js';

export const backupDir = join(dataDir, 'backups');

// Copia il database una volta al giorno e tiene gli ultimi 7 file.
export function dailyBackup(now = new Date()) {
  try {
    mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    const target = join(backupDir, `spesa-${toDay(now)}.db`);
    if (!existsSync(target)) {
      db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
      chmodSync(target, 0o600);
    }

    const files = readdirSync(backupDir)
      .filter((name) => name.startsWith('spesa-') && name.endsWith('.db'))
      .sort();

    for (const old of files.slice(0, Math.max(0, files.length - 7))) {
      unlinkSync(join(backupDir, old));
    }
  } catch (error) {
    console.error('Backup:', error.message);
  }
}
