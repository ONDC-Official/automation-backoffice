import { parse } from "@babel/parser";
import type * as t from "@babel/types";

/**
 * Finds the ways a playground `validate` function can reject a payload.
 *
 * The code comes from published specs and is treated as untrusted text: it is
 * parsed and inspected, never executed.
 *
 * These styles of reporting a failure are recognised:
 *   1. return { valid: false, description: "..." }
 *   2. return fail("...")            where fail() builds the object in style 1
 *   3. return { valid: false, description: message }
 *                                    where message comes from a local helper
 *   4. errors.push({ ... })          where the array decides the result
 */
export interface L2Failure {
  /** The nearest condition that leads to the failure, or "" if there is none. */
  condition: string;
  /** Source text that identifies the failure message. */
  message: string;
}

export interface L2Analysis {
  failures: L2Failure[];
  /** True when part of the result could not be understood. */
  incomplete: boolean;
}

type FunctionNode =
  | t.FunctionDeclaration
  | t.FunctionExpression
  | t.ArrowFunctionExpression;

const MAX_DEPTH = 8;
const SKIPPED_KEYS = new Set([
  "type",
  "start",
  "end",
  "loc",
  "extra",
  "errors",
  "comments",
  "tokens",
  "leadingComments",
  "trailingComments",
  "innerComments",
]);

const isNode = (value: unknown): value is t.Node =>
  !!value && typeof (value as { type?: unknown }).type === "string";

const isFunction = (node: t.Node | undefined | null): node is FunctionNode =>
  node?.type === "FunctionDeclaration" ||
  node?.type === "FunctionExpression" ||
  node?.type === "ArrowFunctionExpression";

const childrenOf = (node: t.Node): t.Node[] => {
  const children: t.Node[] = [];
  for (const [key, value] of Object.entries(node)) {
    if (SKIPPED_KEYS.has(key)) continue;
    if (Array.isArray(value)) children.push(...value.filter(isNode));
    else if (isNode(value)) children.push(value);
  }
  return children;
};

const propertyOf = (object: t.ObjectExpression, name: string) => {
  for (const property of object.properties) {
    if (property.type !== "ObjectProperty" || property.computed) continue;
    const { key } = property;
    const keyName =
      key.type === "Identifier"
        ? key.name
        : key.type === "StringLiteral"
          ? key.value
          : undefined;
    if (keyName === name) return property.value as t.Expression;
  }
  return undefined;
};

const isEmptyValue = (node: t.Node): boolean =>
  node.type === "NullLiteral" ||
  (node.type === "Identifier" && node.name === "undefined") ||
  (node.type === "BooleanLiteral" && !node.value) ||
  (node.type === "StringLiteral" && node.value === "") ||
  (node.type === "UnaryExpression" && node.operator === "void");

class Analyser {
  private readonly parents = new Map<t.Node, t.Node>();
  private readonly nodes: t.Node[] = [];
  private readonly failures = new Map<string, L2Failure>();
  private incomplete = false;

  constructor(private readonly code: string) {}

  run(): L2Analysis {
    const file = parse(this.code, {
      sourceType: "script",
      allowReturnOutsideFunction: true,
    });
    this.index(file.program);

    const collectors = this.findCollectors();
    // Helpers such as fail(message): each call is a failure of its own.
    const factories = new Set<FunctionNode>();

    for (const node of this.nodes) {
      if (node.type === "ObjectExpression") {
        this.readResultObject(node, collectors, factories);
      } else if (node.type === "CallExpression") {
        this.readCollectorPush(node, collectors, factories);
      }
    }

    for (const node of this.nodes) {
      if (node.type !== "CallExpression") continue;
      const target = this.resolveFunction(node.callee, node);
      if (target && factories.has(target) && !this.isInside(node, target)) {
        this.add(node, node.arguments.map((arg) => this.text(arg)).join(","));
      }
    }

    return {
      failures: [...this.failures.values()],
      incomplete: this.incomplete,
    };
  }

  private index(root: t.Node) {
    const pending: t.Node[] = [root];
    while (pending.length > 0) {
      const node = pending.pop()!;
      this.nodes.push(node);
      for (const child of childrenOf(node)) {
        this.parents.set(child, node);
        pending.push(child);
      }
    }
  }

  // ── Reading failures ──────────────────────────────────────────────────────

  private readResultObject(
    object: t.ObjectExpression,
    collectors: Set<t.Node>,
    factories: Set<FunctionNode>
  ) {
    const valid = propertyOf(object, "valid");
    if (!valid || (valid.type === "BooleanLiteral" && valid.value)) return;

    const description =
      propertyOf(object, "description") ?? propertyOf(object, "message");

    // The individual failures were already added to the array.
    if (this.usesCollector(valid, collectors)) return;
    if (description && this.isCollectorText(description, collectors)) return;

    if (valid.type !== "BooleanLiteral") {
      // `valid: result.valid` passes on a result that is read elsewhere.
      if (valid.type === "MemberExpression") {
        if (!this.isLocalResult(valid.object)) this.incomplete = true;
        return;
      }
      this.add(object, this.text(valid));
      return;
    }

    if (!description) {
      this.add(object, this.text(object));
      return;
    }

    const owner = this.enclosingFunction(object);
    if (owner && this.isHelper(owner) && this.usesParameter(description, owner)) {
      factories.add(owner);
      return;
    }
    this.addMessages(description, object, 0);
  }

  private readCollectorPush(
    call: t.CallExpression,
    collectors: Set<t.Node>,
    factories: Set<FunctionNode>
  ) {
    const { callee } = call;
    if (
      callee.type !== "MemberExpression" ||
      callee.property.type !== "Identifier" ||
      callee.property.name !== "push" ||
      !this.isCollector(callee.object, collectors)
    ) {
      return;
    }
    const owner = this.enclosingFunction(call);
    if (
      owner &&
      this.isHelper(owner) &&
      call.arguments.some((arg) => this.usesParameter(arg, owner))
    ) {
      factories.add(owner);
      return;
    }
    for (const arg of call.arguments) this.add(call, this.text(arg));
  }

  /**
   * Adds each message that an expression can produce. A plain message gives
   * one failure. A call to a local helper gives one for each message that the
   * helper can return.
   */
  private addMessages(node: t.Node, site: t.Node, depth: number) {
    if (isEmptyValue(node)) return;
    if (depth > MAX_DEPTH) {
      this.incomplete = true;
      return;
    }

    if (node.type === "LogicalExpression") {
      if (node.operator !== "&&") this.addMessages(node.left, site, depth + 1);
      this.addMessages(node.right, site, depth + 1);
      return;
    }
    if (node.type === "ConditionalExpression") {
      this.addMessages(node.consequent, node.consequent, depth + 1);
      this.addMessages(node.alternate, node.alternate, depth + 1);
      return;
    }
    if (node.type === "Identifier") {
      const value = this.resolveConstant(node);
      if (value && !isFunction(value)) {
        this.addMessages(value, site, depth + 1);
        return;
      }
    }
    if (node.type === "CallExpression") {
      const target = this.resolveFunction(node.callee, node);
      if (target) {
        this.addHelperMessages(node, target, site, depth);
        return;
      }
    }
    this.add(site, this.text(node));
  }

  private addHelperMessages(
    call: t.CallExpression,
    target: FunctionNode,
    site: t.Node,
    depth: number
  ) {
    const args = call.arguments.map((arg) => this.text(arg)).join(",");
    for (const result of this.resultsOf(target)) {
      if (isEmptyValue(result)) continue;
      if (this.usesParameter(result, target)) {
        // The same helper reports a different failure for each set of inputs.
        const passedOn =
          result.type === "Identifier"
            ? call.arguments[
                target.params.findIndex(
                  (param) =>
                    param.type === "Identifier" && param.name === result.name
                )
              ]
            : undefined;
        if (passedOn) this.addMessages(passedOn, call, depth + 1);
        else this.add(site, `${this.text(result)}(${args})`, result);
      } else {
        this.addMessages(result, result, depth + 1);
      }
    }
  }

  private add(site: t.Node, message: string, conditionFrom: t.Node = site) {
    const condition = this.conditionOf(conditionFrom);
    this.failures.set(`${condition}\u0000${message}`, { condition, message });
  }

  /** The nearest `if`, `? :` or `case` that controls whether a node runs. */
  private conditionOf(node: t.Node): string {
    let child = node;
    let parent = this.parents.get(child);
    while (parent) {
      if (
        (parent.type === "IfStatement" ||
          parent.type === "ConditionalExpression") &&
        parent.test !== child
      ) {
        const test = this.text(parent.test);
        return parent.consequent === child ? test : `!(${test})`;
      }
      if (parent.type === "SwitchCase" && parent.test !== child) {
        const owner = this.parents.get(parent) as t.SwitchStatement;
        const label = parent.test ? this.text(parent.test) : "default";
        return `${this.text(owner.discriminant)}==${label}`;
      }
      child = parent;
      parent = this.parents.get(child);
    }
    return "";
  }

  // ── Error arrays ──────────────────────────────────────────────────────────

  /** Arrays whose contents decide the result, for example `errors`. */
  private findCollectors(): Set<t.Node> {
    const collectors = new Set<t.Node>();
    for (const node of this.nodes) {
      if (node.type !== "ObjectExpression") continue;
      const valid = propertyOf(node, "valid");
      if (!valid) continue;
      const candidates = [
        this.arrayWithLengthCheck(valid),
        this.arrayInText(
          propertyOf(node, "description") ?? propertyOf(node, "message")
        ),
      ];
      for (const candidate of candidates) {
        const declaration = candidate && this.resolveDeclaration(candidate);
        if (
          declaration?.type === "VariableDeclarator" &&
          declaration.init?.type === "ArrayExpression"
        ) {
          collectors.add(declaration);
        }
      }
    }
    return collectors;
  }

  /** `errors.length === 0`, `!errors.length` */
  private arrayWithLengthCheck(node: t.Node): t.Identifier | undefined {
    if (node.type === "BinaryExpression") {
      return (
        this.arrayWithLengthCheck(node.left) ??
        this.arrayWithLengthCheck(node.right)
      );
    }
    if (node.type === "UnaryExpression") {
      return this.arrayWithLengthCheck(node.argument);
    }
    if (
      node.type === "MemberExpression" &&
      node.object.type === "Identifier" &&
      node.property.type === "Identifier" &&
      node.property.name === "length"
    ) {
      return node.object;
    }
    return undefined;
  }

  /** `JSON.stringify(errors)`, `errors.join("; ")`, `errors[0]` */
  private arrayInText(node: t.Node | undefined): t.Identifier | undefined {
    if (!node) return undefined;
    if (node.type === "ConditionalExpression") {
      return this.arrayInText(node.consequent) ?? this.arrayInText(node.alternate);
    }
    if (node.type === "MemberExpression" && node.computed) {
      return node.object.type === "Identifier" ? node.object : undefined;
    }
    if (
      node.type !== "CallExpression" ||
      node.callee.type !== "MemberExpression" ||
      node.callee.property.type !== "Identifier"
    ) {
      return undefined;
    }
    const { object, property } = node.callee;
    const [first] = node.arguments;
    if (property.name === "stringify" && first?.type === "Identifier") {
      return first;
    }
    return property.name === "join" && object.type === "Identifier"
      ? object
      : undefined;
  }

  private isCollector(node: t.Node, collectors: Set<t.Node>): boolean {
    if (node.type !== "Identifier") return false;
    const declaration = this.resolveDeclaration(node);
    return !!declaration && collectors.has(declaration);
  }

  private usesCollector(valid: t.Node, collectors: Set<t.Node>): boolean {
    const array = this.arrayWithLengthCheck(valid);
    return !!array && this.isCollector(array, collectors);
  }

  private isCollectorText(node: t.Node, collectors: Set<t.Node>): boolean {
    const array = this.arrayInText(node);
    return !!array && this.isCollector(array, collectors);
  }

  // ── Names and functions ───────────────────────────────────────────────────

  private text(node: t.Node): string {
    return this.code.slice(node.start!, node.end!).replace(/\s+/g, "");
  }

  private isInside(node: t.Node, ancestor: t.Node): boolean {
    let current: t.Node | undefined = node;
    while (current && current !== ancestor) current = this.parents.get(current);
    return !!current;
  }

  private enclosingFunction(node: t.Node): FunctionNode | undefined {
    let current = this.parents.get(node);
    while (current && !isFunction(current)) current = this.parents.get(current);
    return current as FunctionNode | undefined;
  }

  /** A named local function other than the entry point. */
  private isHelper(fn: FunctionNode): boolean {
    if (fn.type === "FunctionDeclaration") return fn.id?.name !== "validate";
    return this.parents.get(fn)?.type === "VariableDeclarator";
  }

  private usesParameter(node: t.Node, fn: FunctionNode): boolean {
    const names = new Set<string>();
    const collect = (pattern: t.Node) => {
      if (pattern.type === "Identifier") names.add(pattern.name);
      else childrenOf(pattern).forEach(collect);
    };
    fn.params.forEach(collect);
    const pending: t.Node[] = [node];
    while (pending.length > 0) {
      const current = pending.pop()!;
      if (current.type === "Identifier" && names.has(current.name)) return true;
      pending.push(...childrenOf(current));
    }
    return false;
  }

  private resultsOf(fn: FunctionNode): t.Node[] {
    if (fn.body.type !== "BlockStatement") return [fn.body];
    const results: t.Node[] = [];
    const pending: t.Node[] = [fn.body];
    while (pending.length > 0) {
      const node = pending.pop()!;
      if (isFunction(node)) continue;
      if (node.type === "ReturnStatement") {
        if (node.argument) results.push(node.argument);
        continue;
      }
      pending.push(...childrenOf(node));
    }
    return results;
  }

  /** Finds the declaration that a name refers to, from the inside out. */
  private resolveDeclaration(identifier: t.Identifier): t.Node | undefined {
    let scope = this.parents.get(identifier);
    while (scope) {
      if (scope.type === "BlockStatement" || scope.type === "Program") {
        for (const statement of scope.body) {
          if (
            statement.type === "FunctionDeclaration" &&
            statement.id?.name === identifier.name
          ) {
            return statement;
          }
          if (statement.type !== "VariableDeclaration") continue;
          for (const declarator of statement.declarations) {
            if (
              declarator.id.type === "Identifier" &&
              declarator.id.name === identifier.name
            ) {
              return declarator;
            }
          }
        }
      }
      if (
        isFunction(scope) &&
        scope.params.some(
          (param) =>
            param.type === "Identifier" && param.name === identifier.name
        )
      ) {
        return undefined;
      }
      scope = this.parents.get(scope);
    }
    return undefined;
  }

  private resolveConstant(identifier: t.Identifier): t.Node | undefined {
    const declaration = this.resolveDeclaration(identifier);
    if (declaration?.type !== "VariableDeclarator") return undefined;
    const statement = this.parents.get(declaration) as t.VariableDeclaration;
    return statement.kind === "const" && declaration.init
      ? declaration.init
      : undefined;
  }

  private resolveFunction(
    callee: t.Node,
    from: t.Node
  ): FunctionNode | undefined {
    if (isFunction(callee)) return callee;
    if (callee.type !== "Identifier" || !this.parents.has(from)) return undefined;
    const declaration = this.resolveDeclaration(callee);
    if (isFunction(declaration)) return declaration;
    if (
      declaration?.type === "VariableDeclarator" &&
      isFunction(declaration.init)
    ) {
      return declaration.init;
    }
    return undefined;
  }

  /** Whether `result` in `result.valid` comes from a function in this code. */
  private isLocalResult(node: t.Node): boolean {
    const value =
      node.type === "Identifier" ? this.resolveConstant(node) : node;
    return (
      value?.type === "CallExpression" &&
      !!this.resolveFunction(value.callee, value)
    );
  }
}

export const analyseValidate = (code: string): L2Analysis =>
  new Analyser(code).run();
