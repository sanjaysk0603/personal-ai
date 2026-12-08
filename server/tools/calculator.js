function evaluate(expression) {
  if (typeof expression !== 'string' || expression.length === 0 || expression.length > 500) {
    throw new Error('Expression must be a non-empty string of at most 500 characters.');
  }

  expression = expression.trim().replace(/[?]+$/, '').replace(/^what\s+is\s+/i, '').trim();
  const naturalPercentOf = expression.match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s+percent\s+of\s+([+-]?(?:\d+(?:\.\d*)?|\.\d+))$/i);
  const percentOf = naturalPercentOf || expression.match(/^(.+?)\s*(?:%|percent)\s+of\s+(.+)$/i);
  if (percentOf) {
    expression = `((${percentOf[1]}) / 100) * (${percentOf[2]})`;
  }

  let index = 0;
  const skipSpaces = () => {
    while (/\s/.test(expression[index] || '')) index += 1;
  };

  function parseExpression() {
    let value = parseTerm();
    while (true) {
      skipSpaces();
      const operator = expression[index];
      if (operator !== '+' && operator !== '-') return value;
      index += 1;
      const right = parseTerm();
      value = operator === '+' ? value + right : value - right;
    }
  }

  function parseTerm() {
    let value = parseUnary();
    while (true) {
      skipSpaces();
      const operator = expression[index];
      if (!['*', '/', '%'].includes(operator)) return value;
      index += 1;
      const right = parseUnary();
      if ((operator === '/' || operator === '%') && right === 0) {
        throw new Error('Division by zero is not allowed.');
      }
      if (operator === '*') value *= right;
      if (operator === '/') value /= right;
      if (operator === '%') value %= right;
    }
  }

  function parseUnary() {
    skipSpaces();
    if (expression[index] === '+') {
      index += 1;
      return parseUnary();
    }
    if (expression[index] === '-') {
      index += 1;
      return -parseUnary();
    }
    return parsePower();
  }

  function parsePower() {
    let value = parsePrimary();
    skipSpaces();
    if (expression[index] === '^') {
      index += 1;
      value **= parseUnary();
    }
    return value;
  }

  function parsePrimary() {
    skipSpaces();
    if (expression[index] === '(') {
      index += 1;
      const value = parseExpression();
      skipSpaces();
      if (expression[index] !== ')') throw new Error('Missing closing parenthesis.');
      index += 1;
      return value;
    }

    const number = expression.slice(index).match(/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/i);
    if (!number) throw new Error(`Expected a number at position ${index + 1}.`);
    index += number[0].length;
    return Number(number[0]);
  }

  const value = parseExpression();
  skipSpaces();
  if (index !== expression.length) throw new Error(`Unexpected character at position ${index + 1}.`);
  if (!Number.isFinite(value)) throw new Error('Result is outside the supported numeric range.');
  return value;
}

module.exports = {
  name: 'calculator',
  description: 'Evaluate arithmetic using numbers, parentheses, +, -, *, /, %, and ^. Percent-of expressions such as "18% of 2450" are supported.',
  parameters: {
    type: 'object',
    properties: { expression: { type: 'string', description: 'Arithmetic expression such as (12 + 3) * 4, 18% of 2450, or 2450 * 18 / 100.' } },
    required: ['expression'],
  },
  execute({ expression }) {
    return { expression, result: evaluate(expression) };
  },
};
