// Directives are exempt. Bare `eslint`, `global` and `exported` only count in block comments, as in ESLint itself.
const TS_DIRECTIVE = /^\s*@ts-(ignore|expect-error|nocheck|check)\b/;
const LINE_DIRECTIVE = /^(\s*eslint-(disable(-next-line|-line)?|enable)(\s|$)|\/\s*<reference\s)/;
const BLOCK_DIRECTIVE = /^\s*(eslint(-disable(-next-line|-line)?|-enable|-env)?|globals?|exported)(\s|$)/;
const isDirective = (comment) => TS_DIRECTIVE.test(comment.value) || (comment.type === 'Line' ? LINE_DIRECTIVE : BLOCK_DIRECTIVE).test(comment.value);
const contentLines = (text) =>
  text
    .split('\n')
    .map((line) => line.replace(/^\s*\*?/, '').trim())
    .filter(Boolean).length;

export default {
  meta: {
    type: 'suggestion',
    docs: { description: 'Limit how many lines a comment may span' },
    schema: [
      {
        type: 'object',
        properties: { max: { type: 'integer', minimum: 1 } },
        additionalProperties: false
      }
    ],
    messages: {
      tooLong: 'Comment spans {{count}} lines. Keep comments to {{max}} or fewer.'
    }
  },
  create(context) {
    const max = context.options[0]?.max ?? 2;
    const sourceCode = context.sourceCode;

    function check(comments) {
      const count = comments.reduce(
        (sum, comment) => sum + contentLines(comment.value),
        0
      );

      if (count > max)
        context.report({
          loc: { start: comments[0].loc.start, end: comments.at(-1).loc.end },
          messageId: 'tooLong',
          data: { count, max }
        });
    }

    return {
      Program() {
        let run = [];

        for (const comment of sourceCode.getAllComments()) {
          if (isDirective(comment)) continue;

          if (comment.type === 'Block') {
            check([comment]);
            continue;
          }

          const prev = run.at(-1);

          // Line comments on consecutive lines read as one comment, whatever their indentation.
          if (prev && prev.loc.end.line + 1 !== comment.loc.start.line) {
            check(run);
            run = [];
          }

          run.push(comment);
        }

        if (run.length) check(run);
      }
    };
  }
};
