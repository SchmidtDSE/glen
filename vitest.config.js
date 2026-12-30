import { defineConfig, coverageConfigDefaults } from 'vitest/config';

// Node 25 and later have a localStorage of their own, undefined without a file
// to keep it in, and it hides jsdom's from the tests. The flag that turns it
// off is an error on a Node too old to know it.
const NO_WEBSTORAGE = '--no-experimental-webstorage';
const execArgv = process.allowedNodeEnvironmentFlags.has(NO_WEBSTORAGE) ? [NO_WEBSTORAGE] : [];

export default defineConfig({
    test: {
        poolOptions: { forks: { execArgv }, threads: { execArgv } },
        coverage: {
            // app/vendor/ holds pre-bundled third-party artifacts (#343), not
            // code we write or test, which would otherwise count as untested
            // lines. Spread the defaults so excluding them doesn't drop vitest's
            // built-in exclusions (node_modules, test files, configs).
            exclude: [...coverageConfigDefaults.exclude, 'app/vendor/**'],
        },
    },
});
