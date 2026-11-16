import { execSync } from 'node:child_process';

const git = (args) => {
  try {
    return execSync(`git ${args}`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return '';
  }
};

// Explicit GIT_COMMIT_* vars win, then Vercel's Git metadata, then the local repo (e.g. localhost).
const { env } = process;

/** @type {import('next').NextConfig} */
const nextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  agentRules: false,
  env: {
    GIT_COMMIT_SHA: env.GIT_COMMIT_SHA || env.VERCEL_GIT_COMMIT_SHA || git('rev-parse HEAD'),
    GIT_COMMIT_REF: env.GIT_COMMIT_REF || env.VERCEL_GIT_COMMIT_REF || git('rev-parse --abbrev-ref HEAD'),
    GIT_COMMIT_AUTHOR: env.GIT_COMMIT_AUTHOR || env.VERCEL_GIT_COMMIT_AUTHOR_LOGIN || env.VERCEL_GIT_COMMIT_AUTHOR_NAME || git('log -1 --format=%an')
  },
  experimental: {
    authInterrupts: true
  },
  turbopack: {
    rules: {
      '*.css': {
        loaders: ['@tailwindcss/turbopack'],
        as: '*.css'
      }
    }
  }
};

export default nextConfig;
