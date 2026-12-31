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

const CODE_ENDINGS = ["ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts"];
export const CODE_FILE = new RegExp(`\\.(${CODE_ENDINGS.join("|")})$`);

export const SLACK_ADDRESS =
  /\bchat[._](postMessage|scheduleMessage|postEphemeral|meMessage|update|startStream|appendStream)\b|\bfiles\.(upload|completeUploadExternal)\b|slack\.com\/api|hooks\.slack(-gov)?\.com|slack_?webhook|response_?url|@slack\/|slackapi\//i;

const POSTS_NO_MESSAGE = new Set([
  "chat.delete",
  "chat.getPermalink",
  "views.open",
  "views.publish",
]);

type Call = ts.CallExpression | ts.NewExpression;
type Named = { name: string; local: boolean; makesOne?: boolean };
type Step = { call: Call } | Named | "done" | "lost";

interface SourceFile {
  path: string;
  tree: ts.SourceFile;
  nodes: ts.Node[];
  slack: Set<ts.Node>;
  whole: Map<string, string>;
  links: { to: string; from: string }[];
  notNamed: { node: ts.Node; file: string }[];
}

export function findSenders(files: Map<string, string>): Senders {
  const sources = [...files]
    .filter(([path]) => CODE_FILE.test(path))
    .map(([path, text]) => readSource(path, text, files));
  const senders = new Set<string>();
  const makers = new Set<string>();
  const addresses = new Set<string>();
  const handedOver = new Set<string>();
  const places = new Map<string, SendPlace>();
  const lost = new Set<string>();

  const isSender = (node: ts.Node, source: SourceFile): boolean => {
    if (!ts.isIdentifier(node) && !isPickedText(node)) return false;
    const from = wholeFileOf(node, source) ?? source.path;
    return (
      senders.has(`${from}#${node.text}`) ||
      (from === source.path && handedOver.has(node.text))
    );
  };
  const isMaker = (node: ts.Node, source: SourceFile): boolean =>
    ts.isIdentifier(node) &&
    makers.has(`${wholeFileOf(node, source) ?? source.path}#${node.text}`);
  const isAddress = (node: ts.Node, source: SourceFile): boolean => {
    if (source.slack.has(node)) return true;
    if (!ts.isIdentifier(node)) return false;
    const from =
      wholeFileOf(node, source) ?? (isMember(node) ? null : source.path);
    return addresses.has(`${from}#${node.text}`);
  };
  const lose = (node: ts.Node, source: SourceFile): void => {
    const what = "text" in node ? node.text : node.getText(source.tree);
    lost.add(`${source.path}:${spotOf(node, source).line} hands on ${what}`);
  };
  const take = (
    step: Step,
    names: Set<string>,
    node: ts.Node,
    source: SourceFile,
  ): void => {
    if (step === "done") return;
    if (step === "lost") lose(node, source);
    else if ("call" in step) addPlace(step.call, source);
    else if (!step.local) handedOver.add(step.name);
    else (step.makesOne ? makers : names).add(`${source.path}#${step.name}`);
  };
  const addPlace = (call: Call, source: SourceFile): void => {
    if (postsNoMessage(call)) return;
    const at = spotOf(call, source);
    const { expression: whole } = call;
    const called = ts.isPropertyAccessExpression(whole) ? whole.name : whole;
    places.set(`${at.file}:${at.line}:${at.column}`, {
      ...at,
      calls: called.getText(source.tree),
      choices: choicesIn(call, source),
    });
    for (const owner of ownersOf(call)) take(owner, senders, called, source);
  };

  const known = () =>
    [senders, makers, addresses, handedOver, places]
      .map((all) => all.size)
      .join();
  let before = "";
  while (before !== known()) {
    before = known();
    for (const source of sources) {
      for (const { to, from } of source.links) {
        for (const names of [senders, makers, addresses]) {
          if (names.has(from)) names.add(to);
        }
      }
      for (const node of source.nodes) {
        if (isMaker(node, source)) {
          take(whereMakerGoes(node), senders, node, source);
        }
        if (isSender(node, source)) {
          take(whereSenderGoes(node), senders, node, source);
        }
        if (isAddress(node, source)) {
          take(whereAddressGoes(node), addresses, node, source);
        }
      }
    }
  }

  const sending = new Set(
    [...senders, ...makers, ...addresses].map((key) => key.split("#")[0]),
  );
  for (const source of sources) {
    for (const { node, file } of source.notNamed) {
      if (sending.has(file)) lose(node, source);
    }
    for (const node of source.nodes) {
      if (!ts.isIdentifier(node) || isMember(node)) continue;
      if (!sending.has(source.whole.get(node.text) ?? "")) continue;
      if (ts.isPropertyAccessExpression(node.parent)) continue;
      if (!onlyNames(node.parent, node)) lose(node, source);
    }
  }

  return { places: [...places.values()], unfollowed: [...lost] };
}

export function filesNamingSlackOutsideCode(
  files: Map<string, string>,
): string[] {
  return [...files]
    .filter(([path, text]) => !CODE_FILE.test(path) && SLACK_ADDRESS.test(text))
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
    nodes: [],
    slack: new Set(),
    whole: new Map(),
    links: [],
    notNamed: [],
  };
  const link = (to: string, from: string, file = path) =>
    source.links.push({ to: `${path}#${to}`, from: `${file}#${from}` });
  const linkAll = (
    names: readonly (ts.ImportOrExportSpecifier | ts.BindingElement)[],
    file?: string,
  ) => {
    for (const { name, propertyName } of names) {
      const from = propertyName ?? name;
      if ("text" in name && "text" in from) link(name.text, from.text, file);
    }
  };

  eachNode(tree, (node) => {
    if (ts.isIdentifier(node) || isPickedText(node)) source.nodes.push(node);
    if (SLACK_ADDRESS.test(wordsOf(node))) {
      source.nodes.push(node);
      source.slack.add(node);
    }
    if (ts.isExportAssignment(node) && ts.isIdentifier(node.expression)) {
      link("default", node.expression.text);
    }
    if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) {
      const flags = ts.getCombinedModifierFlags(node);
      const byDefault = (flags & ts.ModifierFlags.Default) !== 0;
      if (byDefault && node.name) link("default", node.name.text);
    }
    if (ts.isExportDeclaration(node) && !node.moduleSpecifier) {
      const named = node.exportClause;
      if (named && ts.isNamedExports(named)) linkAll(named.elements);
    }

    if (!ts.isStringLiteral(node)) return;
    const file = resolve(path, node.text, files);
    if (!file) return;
    const holder = node.parent;
    if (ts.isImportDeclaration(holder)) {
      const { name, namedBindings: bound } = holder.importClause ?? {};
      if (name) link(name.text, "default", file);
      if (bound && ts.isNamedImports(bound)) linkAll(bound.elements, file);
      else if (bound) source.whole.set(bound.name.text, file);
    } else if (ts.isExportDeclaration(holder)) {
      const named = holder.exportClause;
      if (named && ts.isNamedExports(named)) linkAll(named.elements, file);
      else source.notNamed.push({ node, file });
    } else if (!ts.isLiteralTypeNode(holder)) {
      const kept = nameKeptUnder(holder);
      if (!kept) source.notNamed.push({ node, file });
      else if (ts.isIdentifier(kept)) source.whole.set(kept.text, file);
      else linkAll(kept.elements, file);
    }
  });
  return source;
}

function wordsOf(node: ts.Node): string {
  if (ts.isPropertyAccessExpression(node)) {
    const of = node.expression;
    const before = ts.isPropertyAccessExpression(of) ? of.name : of;
    return ts.isIdentifier(before) && /^(chat|files)$/.test(before.text)
      ? `${before.text}.${node.name.text}`
      : "";
  }
  return ts.isIdentifier(node) ||
    ts.isStringLiteralLike(node) ||
    ts.isTemplateLiteralToken(node)
    ? node.text
    : "";
}

function nameKeptUnder(
  call: ts.Node,
): ts.Identifier | ts.ObjectBindingPattern | null {
  if (!ts.isCallExpression(call)) return null;
  const waits = call.expression.kind === ts.SyntaxKind.ImportKeyword;
  if (waits && !ts.isAwaitExpression(call.parent)) return null;
  const holder = waits ? call.parent.parent : call.parent;
  if (!ts.isVariableDeclaration(holder)) return null;
  if (ts.isIdentifier(holder.name)) return holder.name;
  return ts.isObjectBindingPattern(holder.name) &&
    holder.name.elements.every(
      (one) => !one.dotDotDotToken && ts.isIdentifier(one.name),
    )
    ? holder.name
    : null;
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
  const bare = base.replace(CODE_FILE, "");
  const beside = CODE_ENDINGS.map((end) => `${bare}.${end}`);
  const within = CODE_ENDINGS.map((end) => `${base}/index.${end}`);
  return [base, ...beside, ...within].find((at) => files.has(at)) ?? null;
}

function eachNode(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  node.forEachChild((child) => eachNode(child, visit));
}

function isCall(node: ts.Node): node is Call {
  return ts.isCallExpression(node) || ts.isNewExpression(node);
}

function isMember(node: ts.Node): boolean {
  return (
    ts.isPropertyAccessExpression(node.parent) && node.parent.name === node
  );
}

function isPickedText(node: ts.Node): node is ts.StringLiteral {
  return ts.isStringLiteral(node) && ts.isElementAccessExpression(node.parent);
}

function wholeFileOf(node: ts.Node, source: SourceFile): string | undefined {
  if (!isMember(node)) return undefined;
  const { expression } = node.parent as ts.PropertyAccessExpression;
  return ts.isIdentifier(expression)
    ? source.whole.get(expression.text)
    : undefined;
}

function under(
  name: ts.Node | undefined,
  local: boolean,
  makesOne = false,
): Named | "lost" {
  if (!name) return { name: "default", local, makesOne };
  return ts.isIdentifier(name) || ts.isStringLiteral(name)
    ? { name: name.text, local, makesOne }
    : "lost";
}

function isBinding(node: ts.Node) {
  return (
    ts.isVariableDeclaration(node) ||
    ts.isBindingElement(node) ||
    ts.isParameter(node)
  );
}

function onlyNames(holder: ts.Node, node: ts.Node): boolean {
  if (
    ts.isTypeNode(holder) ||
    ts.isTypeElement(holder) ||
    ts.isQualifiedName(holder) ||
    ts.isImportSpecifier(holder) ||
    ts.isExportSpecifier(holder)
  ) {
    return true;
  }
  const outer = holder.parent?.parent;
  const takenApart =
    ts.isPropertyAssignment(holder) &&
    ts.isBinaryExpression(outer) &&
    outer.left === holder.parent;
  return (
    "name" in holder &&
    holder.name === node &&
    !takenApart &&
    !ts.isPropertyAccessExpression(holder) &&
    !ts.isShorthandPropertyAssignment(holder)
  );
}

function onlyLooksAt(holder: ts.Node, node: ts.Node): boolean {
  if (ts.isParenthesizedExpression(holder)) {
    return onlyLooksAt(holder.parent, holder);
  }
  if (ts.isBinaryExpression(holder)) {
    const { kind } = holder.operatorToken;
    return kind === ts.SyntaxKind.AmpersandAmpersandToken ||
      kind === ts.SyntaxKind.BarBarToken
      ? onlyLooksAt(holder.parent, holder)
      : kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
          kind === ts.SyntaxKind.ExclamationEqualsEqualsToken;
  }
  return (
    ts.isIfStatement(holder) ||
    ts.isTypeOfExpression(holder) ||
    (ts.isConditionalExpression(holder) && holder.condition === node) ||
    (ts.isPrefixUnaryExpression(holder) &&
      holder.operator === ts.SyntaxKind.ExclamationToken)
  );
}

function whereSenderGoes(node: ts.Node): Step {
  const value = isMember(node) ? node.parent : node;
  const holder = value.parent;
  if (isCall(holder)) {
    return holder.expression === value ? { call: holder } : "lost";
  }
  if (onlyNames(holder, value) || onlyLooksAt(holder, value)) return "done";
  if (ts.isShorthandPropertyAssignment(holder)) return under(node, false);
  if (ts.isPropertyAssignment(holder) || ts.isPropertyDeclaration(holder)) {
    return holder.initializer === value ? under(holder.name, false) : "lost";
  }
  if (isBinding(holder)) return under(holder.name, true);
  return ts.isExportAssignment(holder) && value === node ? "done" : "lost";
}

function whereMakerGoes(node: ts.Node): Step {
  const step = whereSenderGoes(node);
  if (step === "done" || step === "lost") return step;
  return "call" in step ? whereSenderGoes(step.call) : "lost";
}

function whereAddressGoes(node: ts.Node): Step {
  for (let at = node; at.parent; at = at.parent) {
    const holder = at.parent;
    if (isCall(holder)) return { call: holder };
    if (onlyNames(holder, at) || onlyLooksAt(holder, at)) return "done";
    if (isBinding(holder)) return under(holder.name, true);
    if (ts.isExportAssignment(holder) && ts.isIdentifier(at)) return "done";
    if (ts.isStatement(holder) || ts.isFunctionLike(holder)) return "lost";
  }
  return "lost";
}

function postsNoMessage(call: Call): boolean {
  const first = call.arguments?.[0];
  return (
    first !== undefined &&
    ts.isStringLiteral(first) &&
    POSTS_NO_MESSAGE.has(first.text)
  );
}

function choicesIn(call: Call, source: SourceFile): Spot[] {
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
  const start = node.getStart(source.tree);
  const at = source.tree.getLineAndCharacterOfPosition(start);
  return { file: source.path, line: at.line + 1, column: at.character };
}

function ownersOf(call: Call): (Named | "lost")[] {
  const owners: (Named | "lost")[] = [];
  let within = false;
  let makesOne = false;
  for (let at: ts.Node = call; at.parent; at = at.parent) {
    const holder = at.parent;
    if (ts.isFunctionLike(at)) {
      within = true;
      if (ts.isFunctionDeclaration(at)) {
        return [...owners, under(at.name, true, makesOne)];
      }
      if (ts.isConstructorDeclaration(at)) {
        return [...owners, under(at.parent.name, true)];
      }
      if (ts.isVariableDeclaration(holder)) {
        return [...owners, under(holder.name, true, makesOne)];
      }
      makesOne =
        ts.isReturnStatement(holder) ||
        (ts.isArrowFunction(holder) && holder.body === at);
      if (ts.isMethodDeclaration(at)) owners.push(under(at.name, false));
      if (ts.isPropertyAssignment(holder) || ts.isPropertyDeclaration(holder)) {
        owners.push(under(holder.name, false));
      }
      const unnamed = ts.isAccessor(at) || ts.isBinaryExpression(holder);
      if (unnamed) owners.push("lost");
    } else if (within && owners.length === 0) {
      if (ts.isExportAssignment(at)) return [under(undefined, true, makesOne)];
      if (
        ts.isVariableDeclaration(at) &&
        ts.isSourceFile(at.parent.parent.parent)
      ) {
        return [under(at.name, true)];
      }
    }
  }
  return owners;
}
