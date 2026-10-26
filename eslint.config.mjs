import wilsoonConfig from '@wilsoon/eslint-config/eslint';

export default [
  {
    ignores: ['.next/**']
  },
  ...wilsoonConfig
  // Add your own rule overrides here - they take precedence.
];
