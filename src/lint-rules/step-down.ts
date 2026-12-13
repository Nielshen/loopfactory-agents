/**
 * Step-down order (spec 3.1, 3.2): a file reads from the general to the
 * detailed. `step-down-types`: a top-level type stands below the last
 * top-level statement that uses it. `step-down-functions`: a top-level
 * function declaration stands below every top-level function declaration that
 * calls it. Cycles are free in both.
 */
import type { Directive, Node, Program, Statement } from 'oxc-parser';
import {
  MARKER_SCHEMA,
  declaredFunction,
  declaredType,
  isFunctionDeclaration,
  isTestFile,
  isTypeTest,
  lineOf,
  typeTestMarker,
  walk,
} from './ast.ts';
import type { Rule } from './rule.ts';

export const stepDownTypes: Rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'A top-level type stands below the last top-level statement that uses it.',
    },
    schema: [MARKER_SCHEMA],
  },
  create: (context) => ({
    Program: (node) => {
      if (node.type !== 'Program') return;
      const marker = typeTestMarker(context.options);
      const text = context.sourceCode.text;
      for (const violation of typeViolations(node, marker))
        context.report({
          node: violation.name,
          message: `\`${violation.label}\` is used further down, last on line ${lineOf(text, violation.lastUser.start)}: move the type below its last user (step-down order).`,
        });
    },
  }),
};

export const stepDownFunctions: Rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'A top-level function declaration stands below every function that calls it.',
    },
    schema: [],
  },
  create: (context) => ({
    Program: (node) => {
      if (node.type !== 'Program' || isTestFile(context.filename)) return;
      const text = context.sourceCode.text;
      const statements = node.body;
      const uses = statements.map(() => new Set<string>());
      for (const statement of statements) {
        const declared = declaredFunction(statement);
        const name = declared?.id?.name;
        if (declared === undefined || name === undefined) continue;
        const variable = context.sourceCode
          .getDeclaredVariables(declared)
          .find((candidate) => candidate.name === name);
        for (const reference of variable?.references ?? []) {
          const offset = reference.identifier.start;
          const user = statements.findIndex(
            (other) => other.start <= offset && offset < other.end,
          );
          uses[user]?.add(name);
        }
      }
      for (const violation of functionViolations(node, uses))
        context.report({
          node: violation.name,
          message: `\`${violation.label}\` is called further down, last on line ${lineOf(text, violation.lastUser.start)}: move the function below its last caller (step-down order).`,
        });
    },
  }),
};

/** The type declarations of `program` that stand above a user (spec 3.1). */
function typeViolations(program: Program, marker: RegExp): Violation[] {
  const statements = program.body;
  const declarations = statements.map((statement) => {
    const declared = declaredType(statement);
    return declared === undefined
      ? undefined
      : { name: declared.id.name, node: declared.id };
  });
  const uses = statements.map((statement) =>
    isTypeTest(statement, marker) ? new Set<string>() : typeNames(statement),
  );
  return violations(statements, declarations, uses, () => true);
}

/**
 * The function declarations of `program` that stand above a caller (spec
 * 3.2). `uses` holds, per top-level statement, the names of the top-level
 * functions it references, as Oxlint's scope analysis resolved them, so a
 * local binding of the same name is no call.
 */
function functionViolations(
  program: Program,
  uses: readonly ReadonlySet<string>[],
): Violation[] {
  const statements = program.body;
  const declarations = statements.map((statement) => {
    const declared = declaredFunction(statement);
    const id = declared?.id ?? undefined;
    return id === undefined ? undefined : { name: id.name, node: id };
  });
  return violations(statements, declarations, uses, (index) => {
    const statement = statements[index];
    return statement !== undefined && isFunctionDeclaration(statement);
  });
}

/**
 * The shared core: a declaration is violated when a user stands below it.
 * Users are statements that name it, minus the statements the declaration
 * itself needs (directly or indirectly), so cycles are free.
 */
function violations(
  statements: readonly (Directive | Statement)[],
  declarations: readonly (Declared | undefined)[],
  uses: readonly ReadonlySet<string>[],
  mayUse: (index: number) => boolean,
): Violation[] {
  const declaring = new Map<string, number[]>();
  declarations.forEach((declared, index) => {
    if (declared === undefined) return;
    declaring.set(declared.name, [
      ...(declaring.get(declared.name) ?? []),
      index,
    ]);
  });
  const dependencies = uses.map((names) =>
    [...names].flatMap((name) => declaring.get(name) ?? []),
  );
  const found: Violation[] = [];
  declarations.forEach((declared, index) => {
    if (declared === undefined) return;
    const needs = reachable(index, dependencies);
    const self = new Set(declaring.get(declared.name));
    let lastUser: number | undefined;
    uses.forEach((names, user) => {
      if (
        names.has(declared.name) &&
        !self.has(user) &&
        !needs.has(user) &&
        mayUse(user)
      )
        lastUser = user;
    });
    const statement = lastUser === undefined ? undefined : statements[lastUser];
    if (lastUser !== undefined && lastUser > index && statement !== undefined)
      found.push({
        name: declared.node,
        label: declared.name,
        index,
        lastUser: statement,
      });
  });
  return found;
}

function reachable(
  start: number,
  dependencies: readonly (readonly number[])[],
): Set<number> {
  const seen = new Set<number>([start]);
  const queue = [start];
  for (let next = queue.pop(); next !== undefined; next = queue.pop())
    for (const target of dependencies[next] ?? [])
      if (!seen.has(target)) {
        seen.add(target);
        queue.push(target);
      }
  return seen;
}

/**
 * The type names a statement uses in a type position: type references,
 * heritage clauses and type parameters of the same name. A `typeof` query
 * names a value and is skipped.
 */
function typeNames(statement: Node): Set<string> {
  const names = new Set<string>();
  walk(statement, (node) => {
    if (node.type === 'TSTypeQuery') return false;
    if (node.type === 'TSTypeReference' && node.typeName.type === 'Identifier')
      names.add(node.typeName.name);
    else if (node.type === 'TSTypeParameter') names.add(node.name.name);
    else if (
      (node.type === 'TSInterfaceHeritage' ||
        node.type === 'TSClassImplements') &&
      node.expression.type === 'Identifier'
    )
      names.add(node.expression.name);
    return true;
  });
  return names;
}

interface Declared {
  readonly name: string;
  readonly node: Node;
}

/** A declaration that stands above its last user. */
interface Violation {
  /** The declaration's name node, where the report sits. */
  readonly name: Node;
  readonly label: string;
  /** Index of the declaring top-level statement. */
  readonly index: number;
  /** The last top-level statement that uses it. */
  readonly lastUser: Directive | Statement;
}
