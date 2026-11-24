import { execFileSync } from 'node:child_process';
import { extname } from 'node:path';

export function runPnpm(args, options = {}) {
  const entry = process.env.npm_execpath;
  if (!entry) throw new Error('Run this command through pnpm.');
  const isJavaScript = ['.js', '.cjs', '.mjs'].includes(extname(entry));
  const executable = isJavaScript ? process.execPath : entry;
  const commandArgs = isJavaScript ? [entry, ...args] : args;
  execFileSync(executable, commandArgs, { stdio: 'inherit', ...options });
}
