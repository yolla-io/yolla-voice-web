import { runPnpm } from './run-pnpm.mjs';

runPnpm(['run', 'build', ...process.argv.slice(2)], {
  env: {
    ...process.env,
    YOLLA_PLATFORM_API_URL: 'https://platform.example.invalid',
  },
});
