import wilsoonConfig from '@wilsoon/eslint-config/eslint';
import maxCommentLines from './eslint/max-comment-lines.mjs';

export default [
  {
    ignores: ['.next/**']
  },
  ...wilsoonConfig,
  {
    files: ['src/**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}'],
    ignores: ['**/*.{test,spec}.*', '**/__tests__/**'],
    plugins: { project: { rules: { 'max-comment-lines': maxCommentLines } } },
    rules: { 'project/max-comment-lines': ['error', { max: 2 }] }
  }
];
