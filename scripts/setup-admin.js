import { randomBytes } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { hashPassword } from '../server/credentials.js';

const root = resolve(import.meta.dirname, '..');
const envFile = resolve(root, '.env.local');
const adminFile = resolve(root, 'local-only', 'admin-access.txt');

let chosen = process.env.NEW_ADMIN_PASSWORD || '';
if (!chosen) {
    if (stdin.isTTY) {
        const rl = createInterface({ input: stdin, output: stdout });
        chosen = (await rl.question('Enter new admin password (min 12 chars, or press Enter to generate a random one): ')).trim();
        rl.close();
    }
    if (!chosen) chosen = randomBytes(18).toString('base64url');
}

const adminHash = await hashPassword(chosen, { minLength: 12 });
let envText = '';
try { envText = await readFile(envFile, 'utf8'); }
catch (error) { if (error.code !== 'ENOENT') throw error; }

const lines = envText.split(/\r?\n/).filter(line => line && !line.startsWith('BOOK_ADMIN_PASSWORD_HASH='));
lines.push(`BOOK_ADMIN_PASSWORD_HASH='${adminHash}'`);
if (!lines.some(line => line.startsWith('BOOK_REQUIRE_LOCATION='))) {
    lines.push("BOOK_REQUIRE_LOCATION='true'");
}
await writeFile(envFile, lines.join('\n') + '\n', { encoding: 'utf8', mode: 0o600 });

await mkdir(resolve(root, 'local-only'), { recursive: true, mode: 0o700 });
await writeFile(adminFile,
    'PRIVATE. Do not upload or commit this file.\n\n'
    + 'Vercel environment variable (copy value without quotes):\n'
    + `BOOK_ADMIN_PASSWORD_HASH='${adminHash}'\n\n`
    + 'Optional location gate toggle (defaults to true):\n'
    + "BOOK_REQUIRE_LOCATION='true'\n",
    { encoding: 'utf8', mode: 0o600 });

console.log('Admin password hash updated in .env.local and local-only/admin-access.txt. Secrets were not printed.');
