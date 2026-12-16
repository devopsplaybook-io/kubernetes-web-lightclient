module.exports = {
  moduleFileExtensions: ["ts", "js"],
  transform: {
    "^.+\\.(ts|tsx|js)$": [
      "@swc/jest",
      {
        jsc: {
          target: "es2020",
        },
      },
    ],
  },
  // cookie@2 (required by light-my-request@6) is ESM-only
  transformIgnorePatterns: ["node_modules/(?!(cookie)/)"],
  coverageProvider: "v8",
  coverageThreshold: {
    global: {
      statements: 80,
      branches: 80,
      functions: 75,
      lines: 80,
    },
    // Security-relevant modules: everything that builds input for kubectl
    // or interprets kubectl output must stay well covered.
    "./src/kubectl/**": {
      statements: 90,
      branches: 85,
      functions: 85,
      lines: 90,
    },
    "./src/cache/KubeResourceRoutes.ts": {
      statements: 90,
      branches: 85,
      functions: 90,
      lines: 90,
    },
    // Stats modules build the CPU/memory history served by the Stats page.
    "./src/stats/StatsData.ts": {
      statements: 95,
      branches: 90,
      functions: 95,
      lines: 95,
    },
    "./src/stats/StatsDataPodUsage.ts": {
      statements: 90,
      branches: 75,
      functions: 90,
      lines: 90,
    },
  },
  testMatch: ["/**/src/**/*.spec.(ts|js)"],
  testEnvironment: "node",
  setupFilesAfterEnv: ["<rootDir>/jest.setup.ts"],
  moduleNameMapper: {
    // uuid v14+ is ESM-only, provide a CJS mock for Jest
    "^uuid$": "<rootDir>/src/test-utils/uuid-mock.ts",
  },
};
