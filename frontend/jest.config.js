const nextJest = require('next/jest');

// Run every test in a zone behind UTC. CI machines sit on UTC, where a
// date-only value formatted in the local zone happens to print the right day;
// here it prints the day before, as it does for visitors in the Americas.
// Set before the workers start, because a test cannot change its own zone:
// Jest hands each test a copy of process.env. An explicit TZ wins, so CI can
// run the zone-sensitive files again in other zones (TZ=Asia/Tokyo pnpm test).
process.env.TZ = process.env.TZ || 'America/Toronto';

const createJestConfig = nextJest({
  // Provide the path to your Next.js app to load next.config.js and .env files
  dir: './',
});

// Add any custom config to be passed to Jest
const customJestConfig = {
  setupFilesAfterEnv: ['<rootDir>/jest.setup.ts'],
  testEnvironment: 'jsdom',
  // jsdom 26 (shipped with jest-environment-jsdom 30) makes window.location
  // non-configurable. Set the origin here instead of redefining it in setup.
  testEnvironmentOptions: {
    url: 'http://localhost:3000/',
  },
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/$1',
  },
  // scripts/ (pnpm test:scripts) and e2e/ (pnpm test:e2e) run under `node --test`.
  testPathIgnorePatterns: ['<rootDir>/node_modules/', '<rootDir>/.next/', '<rootDir>/scripts/', '<rootDir>/e2e/'],
  collectCoverageFrom: [
    'app/**/*.{js,jsx,ts,tsx}',
    '!app/**/*.d.ts',
    '!app/**/layout.tsx',
    '!app/**/page.tsx',
  ],
};

// createJestConfig is exported this way to ensure that next/jest can load the Next.js config which is async
module.exports = createJestConfig(customJestConfig);
