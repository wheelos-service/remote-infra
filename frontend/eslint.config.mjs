import js from '@eslint/js'
import a11y from 'eslint-plugin-jsx-a11y'
import tseslint from 'typescript-eslint'

// Check utility classes in JSX, template literals and shared class strings.
const utilityRules = [
  { pattern: /text-\[([0-9]|1[01])px\]/, message: 'Use the dashboard type scale (12px minimum).' },
  { pattern: /bg-(gradient-|\[(linear|radial|conic)-gradient)/, message: 'Use a solid dashboard surface token.' },
].flatMap(({ pattern, message }) => [
  { selector: `Literal[value=${pattern}]`, message },
  { selector: `TemplateElement[value.raw=${pattern}]`, message },
])

export default tseslint.config({
  files: ['src/**/*.{ts,tsx}', 'tests/**/*.{ts,tsx}', 'playwright.config.ts'],
  extends: [js.configs.recommended, ...tseslint.configs.recommended],
  rules: {
    '@typescript-eslint/no-unused-vars': ['error', { ignoreRestSiblings: true, argsIgnorePattern: '^_', varsIgnorePattern: '^(React|_)' }],
  },
}, {
  // Enrollment validation explicitly rejects control characters.
  files: ['src/lib/admin-api.ts'],
  rules: { 'no-control-regex': 'off' },
}, {
  files: ['src/**/*.tsx'],
  plugins: { 'jsx-a11y': a11y },
  rules: {
    ...a11y.flatConfigs.recommended.rules,
    'no-restricted-syntax': ['error', ...utilityRules],
  },
})
