// The restore and integrity jobs install nothing. Keep the exact, standalone
// ES module they read in git and check that it rebuilds from the typed sources.
import { commands, messages } from '../../src/edge/frame-protocol.ts';
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';

/** @param {string} entry @param {import('esbuild').BuildOptions} options */
async function bundle(entry, options) {
  const result = await build({
    entryPoints: [entry], bundle: true, minify: true, target: 'es2022',
    legalComments: 'eof', charset: 'utf8', ...options, write: false,
  });
  return result.outputFiles[0].text;
}

const frame = await bundle('src/edge/frame.ts', {
  format: 'iife',
  define: {
    FRAME_COMMANDS: JSON.stringify(commands.literals),
    FRAME_MESSAGES: JSON.stringify(messages.literals),
  },
});
const code = await bundle('src/edge/index.ts', {
  format: 'esm', define: { CHECK_SCRIPT: JSON.stringify(frame) },
  banner: { js: '// Generated from src/edge by pnpm run edge:build. Uploaded byte for byte.' },
});
const file = new URL('./worker.js', import.meta.url);
if (process.argv.includes('--check')) {
  if (readFileSync(file, 'utf8') !== code) throw new Error('Worker differs from source. Run pnpm run edge:build.');
} else writeFileSync(file, code);
