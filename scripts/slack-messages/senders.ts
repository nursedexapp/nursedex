import { posix } from "node:path";
import ts from "typescript";

export interface Spot {
  file: string;
  line: number;
  column: number;
}

export interface SendPlace extends Spot {
  calls: string;
  choices: Spot[];
}

export interface Senders {
  places: SendPlace[];
  unfollowed: string[];
}

export const SLACK_ADDRESS =
  /\bchat[._](postMessage|scheduleMessage|postEphemeral|meMessage|update|startStream|appendStream)\b|\bfiles\.(upload|completeUploadExternal)\b|slack\.com\/api|hooks\.slack(-gov)?\.com|slack_webhook|response_url|@slack\/|slackapi\//i;

const POSTS_NO_MESSAGE = new Set([
  "chat.delete",
  "chat.getPermalink",
  "views.open",
  "views.publish",
]);

interface SourceFile {
  path: string;
  tree: ts.SourceFile;
  imported: Map<string, { file: string; name: string }>;
  whole: Map<string, string>;
  addresses: Set<string>;
}

export function findSenders(files: Map<string, string>): Senders {
  const sources = [...files]
    .filter(([path]) => /\.(ts|tsx|js|jsx|mjs|cjs|mts|cts)$/.test(path))
    .map(([path, text]) => readSource(path, text, files));
  const senders = new Set<string>();
  const handedOver = new Set<string>();
  const places = new Map<string, SendPlace>();

  const isSender = (source: SourceFile, name: string): boolean => {
    const from = source.imported.get(name);
    return (
      handedOver.has(name) ||
      senders.has(`${source.path}#${name}`) ||
      (from !== undefined && senders.has(`${from.file}#${from.name}`))
    );
  };

  let known = -1;
  while (known !== senders.size + handedOver.size + places.size) {
    known = senders.size + handedOver.size + places.size;
    for (const source of sources) {
      eachNode(source.tree, (node) => {
        const alias = aliasOf(node);
        if (alias && isSender(source, alias.of)) {
          if (alias.local) senders.add(`${source.path}#${alias.name}`);
          else handedOver.add(alias.name);
        }
        if (!isCall(node)) return;
        const called = calledName(node, source);
        const sends =
          (called !== null &&
            (called.file === null
              ? isSender(source, called.name)
              : senders.has(`${called.file}#${called.name}`))) ||
          (node.arguments ?? []).some((given) => namesSlack(given, source));
        if (!sends || postsNoMessage(node)) return;

        const at = spotOf(node, source);
        places.set(`${at.file}:${at.line}:${at.column}`, {
          ...at,
          calls: called?.name ?? node.expression.getText(source.tree),
          choices: choicesIn(node, source),
        });
        const owner = ownerOf(node);
        if (owner?.local) senders.add(`${source.path}#${owner.name}`);
        else if (owner) handedOver.add(owner.name);
      });
    }
  }

  const unfollowed: string[] = [];
  for (const source of sources) {
    eachNode(source.tree, (node) => {
      if (!ts.isIdentifier(node) || !isSender(source, node.text)) return;
      if (isFollowed(node)) return;
      const at = spotOf(node, source);
      unfollowed.push(`${at.file}:${at.line} hands on ${node.text}`);
    });
  }

  return { places: [...places.values()], unfollowed };
}

export function filesNamingSlackOutsideCode(
  files: Map<string, string>,
): string[] {
  return [...files]
    .filter(
      ([path, text]) =>
        !/\.(ts|tsx|js|jsx|mjs|cjs|mts|cts)$/.test(path) &&
        SLACK_ADDRESS.test(text),
    )
    .map(([path]) => path);
}

function readSource(
  path: string,
  text: string,
  files: Map<string, string>,
): SourceFile {
  const tree = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const source: SourceFile = {
    path,
    tree,
    imported: new Map(),
    whole: new Map(),
    addresses: new Set(),
  };
  eachNode(tree, (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      !ts.isArrowFunction(node.initializer) &&
      !ts.isCallExpression(node.initializer) &&
      namesSlack(node.initializer, source)
    ) {
      source.addresses.add(node.name.text);
    }
    if (!ts.isImportDeclaration(node)) return;
    if (!ts.isStringLiteral(node.moduleSpecifier)) return;
    const from = resolve(path, node.moduleSpecifier.text, files);
    if (!from) return;
    const clause = node.importClause;
    if (clause?.name) {
      source.imported.set(clause.name.text, { file: from, name: "default" });
    }
    const bound = clause?.namedBindings;
    if (bound && ts.isNamespaceImport(bound)) {
      source.whole.set(bound.name.text, from);
    }
    if (bound && ts.isNamedImports(bound)) {
      for (const one of bound.elements) {
        source.imported.set(one.name.text, {
          file: from,
          name: (one.propertyName ?? one.name).text,
        });
      }
    }
  });
  return source;
}

function resolve(
  from: string,
  named: string,
  files: Map<string, string>,
): string | null {
  const base = named.startsWith("@/")
    ? `src/${named.slice(2)}`
    : named.startsWith(".")
      ? posix.join(posix.dirname(from), named)
      : null;
  if (!base) return null;
  const endings = ["", ".ts", ".tsx", ".mjs", ".js", "/index.ts", "/index.tsx"];
  return endings.map((end) => base + end).find((p) => files.has(p)) ?? null;
}

function eachNode(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  node.forEachChild((child) => eachNode(child, visit));
}

function isCall(node: ts.Node): node is ts.CallExpression | ts.NewExpression {
  return ts.isCallExpression(node) || ts.isNewExpression(node);
}

function calledName(
  call: ts.CallExpression | ts.NewExpression,
  source: SourceFile,
): { file: string | null; name: string } | null {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return { file: null, name: callee.text };
  if (!ts.isPropertyAccessExpression(callee)) return null;
  const file = ts.isIdentifier(callee.expression)
    ? source.whole.get(callee.expression.text)
    : undefined;
  return { file: file ?? null, name: callee.name.text };
}

function namesSlack(node: ts.Node, source: SourceFile): boolean {
  if (ts.isFunctionLike(node) || isCall(node)) return false;
  if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) {
    return SLACK_ADDRESS.test(node.text);
  }
  if (ts.isIdentifier(node)) return source.addresses.has(node.text);
  return (
    node.forEachChild((child) => namesSlack(child, source) || undefined) ??
    false
  );
}

function postsNoMessage(call: ts.CallExpression | ts.NewExpression): boolean {
  const first = call.arguments?.[0];
  return (
    first !== undefined &&
    ts.isStringLiteral(first) &&
    POSTS_NO_MESSAGE.has(first.text)
  );
}

function choicesIn(
  call: ts.CallExpression | ts.NewExpression,
  source: SourceFile,
): Spot[] {
  const found: Spot[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isConditionalExpression(node)) {
      found.push(spotOf(node.whenTrue, source), spotOf(node.whenFalse, source));
    }
    node.forEachChild(visit);
  };
  call.arguments?.forEach(visit);
  return found;
}

function spotOf(node: ts.Node, source: SourceFile): Spot {
  const at = source.tree.getLineAndCharacterOfPosition(
    node.getStart(source.tree),
  );
  return { file: source.path, line: at.line + 1, column: at.character };
}

function ownerOf(node: ts.Node): { name: string; local: boolean } | null {
  let inside: ts.Node = node;
  while (inside.parent && !ts.isFunctionLike(inside)) inside = inside.parent;
  if (!ts.isFunctionLike(inside)) return null;
  if (ts.isFunctionDeclaration(inside)) {
    return { name: inside.name?.text ?? "default", local: true };
  }
  if (ts.isMethodDeclaration(inside) && ts.isIdentifier(inside.name)) {
    return { name: inside.name.text, local: false };
  }
  const holder = inside.parent;
  if (ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name)) {
    return { name: holder.name.text, local: true };
  }
  if (ts.isPropertyAssignment(holder) && ts.isIdentifier(holder.name)) {
    return { name: holder.name.text, local: false };
  }
  return null;
}

function aliasOf(
  node: ts.Node,
): { name: string; of: string; local: boolean } | null {
  if (
    ts.isPropertyAssignment(node) &&
    ts.isIdentifier(node.name) &&
    ts.isIdentifier(node.initializer)
  ) {
    return { name: node.name.text, of: node.initializer.text, local: false };
  }
  if (ts.isShorthandPropertyAssignment(node)) {
    return { name: node.name.text, of: node.name.text, local: false };
  }
  if (
    (ts.isVariableDeclaration(node) ||
      ts.isBindingElement(node) ||
      ts.isParameter(node)) &&
    ts.isIdentifier(node.name) &&
    node.initializer &&
    ts.isIdentifier(node.initializer)
  ) {
    return { name: node.name.text, of: node.initializer.text, local: true };
  }
  return null;
}

function isFollowed(name: ts.Identifier): boolean {
  const holder = name.parent;
  if (isCall(holder)) return holder.expression === name;
  if (ts.isPropertyAccessExpression(holder)) {
    return holder.name === name && isCall(holder.parent);
  }
  if (ts.isExportSpecifier(holder)) {
    return holder.parent.parent.moduleSpecifier === undefined;
  }
  return (
    ts.isPropertyAssignment(holder) ||
    ts.isShorthandPropertyAssignment(holder) ||
    ts.isVariableDeclaration(holder) ||
    ts.isBindingElement(holder) ||
    ts.isParameter(holder) ||
    ts.isFunctionDeclaration(holder) ||
    ts.isMethodDeclaration(holder) ||
    ts.isImportSpecifier(holder) ||
    ts.isImportClause(holder) ||
    ts.isPropertySignature(holder) ||
    ts.isTypeQueryNode(holder)
  );
}
