// SPDX-License-Identifier: BSD-3-Clause
// Shortens the GLSL of a WebGL2 pass. A frame carries the fragment source of every capture that
// runs it, so the build removes what the stage does not need and no app has to.

interface Token {
  readonly text: string;
  readonly kind: 'word' | 'number' | 'punctuation' | 'directive';
  /** Whether white space or a comment came before it. */
  readonly spaced: boolean;
}

const pattern =
  /(\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(#[^\n]*)|([A-Za-z_]\w*)|((?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?[uUfF]?)|([^\s\w])/gy;

function tokens(source: string): Token[] {
  const found: Token[] = [];
  let spaced = false;
  let at = 0;
  pattern.lastIndex = 0;
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    at = pattern.lastIndex;
    const [, space, directive, word, number, punctuation] = match;
    if (space !== undefined) {
      spaced = true;
      continue;
    }
    if (directive !== undefined) {
      // A directive is a line of its own.
      const line = source.lastIndexOf('\n', match.index) + 1;
      if (source.slice(line, match.index).trim()) throw new Error('Unexpected # in GLSL');
      found.push({ text: directive.trimEnd(), kind: 'directive', spaced: true });
    } else if (word !== undefined) found.push({ text: word, kind: 'word', spaced });
    else if (number !== undefined) found.push({ text: number, kind: 'number', spaced });
    else found.push({ text: punctuation!, kind: 'punctuation', spaced });
    spaced = false;
  }
  if (at !== source.length) throw new Error('Unrecognized GLSL at offset ' + at);
  return found;
}

interface FunctionRange {
  readonly name: string;
  /** Indices of the first token of the definition and of the brace that closes it. */
  readonly start: number;
  readonly end: number;
  readonly calls: ReadonlySet<string>;
}

/** Function definitions at the top level: a brace that follows the parameter list. */
function functions(list: readonly Token[]): FunctionRange[] {
  const found: FunctionRange[] = [];
  let statement = 0;
  for (let i = 0; i < list.length; i++) {
    const { text, kind } = list[i]!;
    if (kind === 'directive' || text === ';') statement = i + 1;
    else if (text === '{') {
      let depth = 1;
      let end = i + 1;
      for (; end < list.length && depth; end++) {
        if (list[end]!.text === '{') depth++;
        else if (list[end]!.text === '}') depth--;
      }
      if (depth) throw new Error('Unbalanced braces in GLSL');
      end--;
      if (list[i - 1]?.text === ')') {
        let open = i - 1;
        for (let parens = 0; open >= statement; open--) {
          if (list[open]!.text === ')') parens++;
          else if (list[open]!.text === '(' && --parens === 0) break;
        }
        const name = list[open - 1];
        if (open <= statement || name?.kind !== 'word')
          throw new Error('Unrecognized GLSL function definition');
        const calls = new Set<string>();
        for (let j = i + 1; j < end; j++)
          if (list[j]!.kind === 'word' && list[j + 1]?.text === '(') calls.add(list[j]!.text);
        found.push({ name: name.text, start: statement, end, calls });
      }
      i = end;
      statement = end + 1;
    }
  }
  return found;
}

const wordEnd = /[\w.]$/;
const wordStart = /^[\w.]/;
const operatorEnd = /[-+*/<>=!&|^%]$/;
const operatorStart = /^[-+*/<>=!&|^%]/;

/**
 * The fragment shader with the functions `main` does not reach removed, the instances of its
 * uniform blocks renamed after their bindings and no white space a GLSL compiler does not need.
 * Block and sampler names stay, since the bindings name them.
 */
export function compactFragment(source: string): string {
  const list = tokens(source);
  const defined = functions(list);
  const byName = new Map(defined.map((fn) => [fn.name, fn]));
  if (byName.size !== defined.length) throw new Error('GLSL defines a function twice');
  const reachable = new Set(['main']);
  const pending = ['main'];
  for (let name = pending.pop(); name !== undefined; name = pending.pop())
    for (const call of byName.get(name)?.calls ?? [])
      if (!reachable.has(call)) {
        reachable.add(call);
        pending.push(call);
      }
  if (!byName.has('main')) throw new Error('GLSL has no main');
  const dropped = new Set<number>();
  for (const { name, start, end } of defined)
    if (!reachable.has(name)) for (let i = start; i <= end; i++) dropped.add(i);
  const kept = list.filter((_token, index) => !dropped.has(index));

  // `uniform Block { Type _group_1_binding_0_fs; };` declares the instance every use names.
  const names = new Set(kept.filter(({ kind }) => kind === 'word').map(({ text }) => text));
  const renamed = new Map<string, string>();
  for (let i = 0; i + 6 < kept.length; i++) {
    const instance = kept[i + 4]!;
    const binding = /^_group_(\d+)_binding_(\d+)_fs$/.exec(instance.text);
    const short = binding && 'g' + binding[1] + 'b' + binding[2];
    if (
      kept[i]!.text === 'uniform' &&
      kept[i + 2]!.text === '{' &&
      kept[i + 5]!.text === ';' &&
      kept[i + 6]!.text === '}' &&
      short &&
      !names.has(short)
    )
      renamed.set(instance.text, short);
  }

  let text = '';
  let previous: Token | undefined;
  for (const token of kept) {
    const value = (token.kind === 'word' && renamed.get(token.text)) || token.text;
    if (token.kind === 'directive' || previous?.kind === 'directive') {
      if (text) text += '\n';
    } else if (
      token.spaced &&
      ((wordEnd.test(text) && wordStart.test(value)) ||
        (operatorEnd.test(text) && operatorStart.test(value)))
    )
      text += ' ';
    text += value;
    previous = token;
  }
  return text + '\n';
}
