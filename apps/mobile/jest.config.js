// Native tests run through jest-expo (Stage 2, HPA-179); the root Vitest
// workspace does not include this project on purpose.
const { transform: expoTransform } = require('jest-expo/jest-preset')
/** @type {import('jest').Config} */
module.exports = {
  preset: 'jest-expo',
  // jest-expo's transform covers js/jsx/ts/tsx only; ESM-only deps ship .mjs
  // (magic-string via @tailwindcss/node 4.3.5+). Reuse its babel-jest tuple.
  transform: {
    ...expoTransform,
    '^.+\\.mjs$': expoTransform['\\.[jt]sx?$'],
  },
  setupFiles: ['./jest.setup.js'],
  // Workspace TS sources resolve through node_modules symlinks; transform
  // them (and the native deps jest-expo already allowlists) for Node.
  transformIgnorePatterns: [
    // `standard-navigation` is expo-router's ESM navigation helper; the Ice
    // Slide board reaches expo-router through the shared leaderboard kit.
    // `magic-string` >= 1 is ESM-only (via @tailwindcss/node 4.3.5+, used by
    // NativeUiSource.test.ts); transform it (and its sourcemap-codec dep) too.
    'node_modules/(?!((jest-)?react-native|@react-native(-community)?|expo(nent)?|@expo(nent)?/.*|@expo-google-fonts/.*|@cetus/.*|nativewind|react-native-css|standard-navigation|magic-string|@jridgewell/sourcemap-codec))',
  ],
}
