// Tool comments that must keep their exact form, whatever their length.
const DIRECTIVE = /^\s*(eslint|global|@ts-)/;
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
          if (DIRECTIVE.test(comment.value)) continue;

          if (comment.type === 'Block') {
            check([comment]);
            continue;
          }

          const prev = run.at(-1);

          if (
            prev
            && (prev.loc.end.line + 1 !== comment.loc.start.line
              || prev.loc.start.column !== comment.loc.start.column)
          ) {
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
