export default {
  rules: {
    'at-rule-no-unknown': [true, { ignoreAtRules: ['tailwind', 'apply'] }],
    'block-no-empty': true,
    'color-no-invalid-hex': true,
    'declaration-block-no-duplicate-properties': true,
    'declaration-block-no-shorthand-property-overrides': true,
    'declaration-property-value-disallowed-list': { 'font-size': [/^(?:[0-9]|1[01])px$/] },
    'function-disallowed-list': [/^(repeating-)?(linear|radial|conic)-gradient$/],
    'no-duplicate-selectors': true,
    'property-no-unknown': true,
    'selector-pseudo-class-no-unknown': true,
    'unit-no-unknown': true,
  },
}
