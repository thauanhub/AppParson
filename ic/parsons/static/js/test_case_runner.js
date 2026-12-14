(function (global) {
  const TESTS_MARKER = '__PARSONS_TESTS__:';
  const RESULT_MARKER = '__PARSONS_RESULT__:';

  function executePython(code) {
    let output = '';
    Sk.configure({
      output: text => { output += text; },
      read: name => {
        if (!Sk.builtinFiles || !Sk.builtinFiles.files[name]) {
          throw new Error('Arquivo não encontrado: ' + name);
        }
        return Sk.builtinFiles.files[name];
      },
    });

    return Sk.misceval.asyncToPromise(() => Sk.importMainWithBody(
      '<parsons-tests>', false, code, true
    )).then(() => output);
  }

  function pythonLiteral(value) {
    if (value === null) return 'None';
    if (value === true) return 'True';
    if (value === false) return 'False';
    if (typeof value === 'string') return JSON.stringify(value);
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    if (Array.isArray(value)) {
      return '[' + value.map(pythonLiteral).join(', ') + ']';
    }
    if (value && typeof value === 'object') {
      return '{' + Object.entries(value).map(([key, item]) =>
        pythonLiteral(key) + ': ' + pythonLiteral(item)
      ).join(', ') + '}';
    }
    throw new Error('Argumento de teste não suportado.');
  }

  function markedValue(output, marker) {
    const markerIndex = output.lastIndexOf(marker);
    if (markerIndex < 0) {
      throw new Error('A execução não retornou o resultado esperado.');
    }
    return output.slice(markerIndex + marker.length).split(/\r?\n/, 1)[0].trim();
  }

  function parsePythonLiteral(source) {
    let index = 0;

    function skipWhitespace() {
      while (/\s/.test(source[index] || '')) index += 1;
    }

    function parseString() {
      const quote = source[index++];
      let value = '';
      while (index < source.length) {
        const character = source[index++];
        if (character === quote) return value;
        if (character !== '\\') {
          value += character;
          continue;
        }

        const escaped = source[index++];
        const escapes = {
          '\\': '\\',
          "'": "'",
          '"': '"',
          n: '\n',
          r: '\r',
          t: '\t',
          b: '\b',
          f: '\f',
        };
        if (Object.prototype.hasOwnProperty.call(escapes, escaped)) {
          value += escapes[escaped];
        } else if (escaped === 'x' || escaped === 'u' || escaped === 'U') {
          const digits = escaped === 'x' ? 2 : escaped === 'u' ? 4 : 8;
          const codePoint = parseInt(source.slice(index, index + digits), 16);
          if (Number.isNaN(codePoint)) throw new Error('String de teste inválida.');
          value += String.fromCodePoint(codePoint);
          index += digits;
        } else {
          value += '\\' + escaped;
        }
      }
      throw new Error('String de teste não foi terminada.');
    }

    function parseSequence(closing) {
      index += 1;
      const values = [];
      skipWhitespace();
      while (source[index] !== closing) {
        values.push(parseValue());
        skipWhitespace();
        if (source[index] === ',') {
          index += 1;
          skipWhitespace();
        } else if (source[index] !== closing) {
          throw new Error('Lista de argumentos inválida.');
        }
      }
      index += 1;
      return values;
    }

    function parseDictionary() {
      index += 1;
      const value = {};
      skipWhitespace();
      while (source[index] !== '}') {
        const key = parseValue();
        skipWhitespace();
        if (source[index++] !== ':') throw new Error('Dicionário de teste inválido.');
        skipWhitespace();
        value[key] = parseValue();
        skipWhitespace();
        if (source[index] === ',') {
          index += 1;
          skipWhitespace();
        } else if (source[index] !== '}') {
          throw new Error('Dicionário de teste inválido.');
        }
      }
      index += 1;
      return value;
    }

    function parseValue() {
      skipWhitespace();
      const character = source[index];
      if (character === '[') return parseSequence(']');
      if (character === '(') return parseSequence(')');
      if (character === '{') return parseDictionary();
      if (character === "'" || character === '"') return parseString();

      const remaining = source.slice(index);
      const keyword = remaining.match(/^(True|False|None)\b/);
      if (keyword) {
        index += keyword[0].length;
        return keyword[0] === 'True' ? true : keyword[0] === 'False' ? false : null;
      }

      const number = remaining.match(/^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/);
      if (number) {
        index += number[0].length;
        return Number(number[0]);
      }
      throw new Error('Valor de teste Python não suportado.');
    }

    const value = parseValue();
    skipWhitespace();
    if (index !== source.length) throw new Error('Dados de teste inválidos.');
    return value;
  }

  function referenceSource(solution, header) {
    if (/^\s*def\s+[A-Za-z_]\w*\s*\(/m.test(solution)) return solution;

    const signature = (header || '').trim();
    if (/^def\s+[A-Za-z_]\w*\s*\(/.test(signature)) {
      return signature + '\n' + solution;
    }
    if (/^[A-Za-z_]\w*\s*\(.*\)\s*:?$/.test(signature)) {
      return 'def ' + signature.replace(/:\s*$/, '') + ':\n' + solution;
    }
    return solution;
  }

  function functionName(source) {
    const match = source.match(/^\s*def\s+([A-Za-z_]\w*)\s*\(/m);
    if (!match) {
      throw new Error('A solução de referência precisa definir uma função Python.');
    }
    return match[1];
  }

  async function run({ generator, student, solution, header }) {
    const reference = referenceSource(solution, header);
    const name = functionName(reference);
    const generatedOutput = await executePython(
      generator + '\nprint(' +
      JSON.stringify(TESTS_MARKER) + ' + repr(generate()))\n'
    );
    const tests = parsePythonLiteral(
      markedValue(generatedOutput, TESTS_MARKER)
    );

    if (!Array.isArray(tests) || tests.some(test => !Array.isArray(test))) {
      throw new Error('generate() deve retornar uma lista de listas de argumentos.');
    }
    if (!tests.length) {
      throw new Error('generate() não retornou nenhum caso de teste.');
    }

    const results = [];
    for (const [index, args] of tests.entries()) {
      const description = `Teste ${index + 1}`;
      let call;
      try {
        call = `${name}(*${pythonLiteral(args)})`;
        const studentOutput = await executePython(
          student + '\nprint(' + JSON.stringify(RESULT_MARKER) +
          ' + repr(' + call + '))\n'
        );
        const expectedOutput = await executePython(
          reference + '\nprint(' + JSON.stringify(RESULT_MARKER) +
          ' + repr(' + call + '))\n'
        );
        const actual = markedValue(studentOutput, RESULT_MARKER);
        const expected = markedValue(expectedOutput, RESULT_MARKER);
        results.push({
          sucesso: actual === expected,
          descricao: description,
          chamada: `${name}(${args.map(value => JSON.stringify(value)).join(', ')})`,
          resultado: actual,
          esperado: expected,
        });
      } catch (error) {
        results.push({
          sucesso: false,
          descricao: description,
          chamada: call || description,
          resultado: '',
          esperado: '',
          erro: String(error),
        });
      }
    }
    return results;
  }

  global.ParsonsTestCaseRunner = { run };
})(window);
