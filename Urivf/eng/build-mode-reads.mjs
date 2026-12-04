// SPDX-License-Identifier: BSD-3-Clause
import path from 'node:path';
import ts from 'typescript';

// Keep one ESM distribution. A Release app folds these guards before tree shaking.
// Debug apps and standalone package consumers retain the runtime diagnostic switches.
export function buildModeReads(program, core) {
  const checker = program.getTypeChecker();
  const getters = new Map();
  for (const [module, owner, properties] of [
    ['constants', 'FoundationBuildMode', { debug: false, profile: false, release: true }],
    ['flutter-error', 'FlutterError', { debugMode: false }],
  ]) {
    for (const file of ['src/foundation/' + module + '.ts', 'dist/foundation/' + module + '.d.ts'])
      getters.set(path.resolve(core, file), { owner, properties });
  }
  return (context) => {
    const f = context.factory;
    function visit(node) {
      if (
        ts.isPropertyAccessExpression(node) &&
        !node.questionDotToken &&
        (ts.isIdentifier(node.expression) || node.expression.kind === ts.SyntaxKind.ThisKeyword) &&
        ['debug', 'release', 'profile', 'debugMode'].includes(node.name.text) &&
        !ts.isAssignmentTarget(node)
      ) {
        const declaration = checker
          .getSymbolAtLocation(node.name)
          ?.declarations?.find(ts.isGetAccessorDeclaration);
        const target =
          declaration && getters.get(path.resolve(declaration.getSourceFile().fileName));
        if (
          target &&
          declaration.parent.name?.text === target.owner &&
          Object.hasOwn(target.properties, node.name.text)
        ) {
          const mode = () => f.createIdentifier('__URIVF_BUILD_MODE__');
          const release = f.createLogicalAnd(
            f.createStrictInequality(
              f.createTypeOfExpression(mode()),
              f.createStringLiteral('undefined'),
            ),
            f.createStrictEquality(mode(), f.createStringLiteral('release')),
          );
          return ts.setTextRange(
            f.createConditionalExpression(
              release,
              undefined,
              target.properties[node.name.text] ? f.createTrue() : f.createFalse(),
              undefined,
              node,
            ),
            node,
          );
        }
      }
      return ts.visitEachChild(node, visit, context);
    }
    return (source) => ts.visitNode(source, visit);
  };
}
