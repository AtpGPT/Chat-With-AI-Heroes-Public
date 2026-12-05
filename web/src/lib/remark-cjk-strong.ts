// CommonMark does not close `**` when it follows punctuation and precedes a letter, which is exactly how Japanese
// AI text is written ("**結論：**本文…"). Those runs stay literal text after parsing; turn them into <strong> here.
// Only plain text nodes are touched, so code spans and code blocks keep their asterisks.

type Node = { type: string; value?: string; children?: Node[] };

const STRONG_RE = /\*\*(?=\S)([^*\n]*?\S)\*\*/g;

function split(value: string): Node[] | null {
  if (!value.includes("**")) return null;
  const out: Node[] = [];
  let last = 0;
  for (const match of value.matchAll(STRONG_RE)) {
    const start = match.index ?? 0;
    if (start > last) out.push({ type: "text", value: value.slice(last, start) });
    out.push({ type: "strong", children: [{ type: "text", value: match[1]! }] });
    last = start + match[0].length;
  }
  if (out.length === 0) return null;
  if (last < value.length) out.push({ type: "text", value: value.slice(last) });
  return out;
}

function walk(node: Node): void {
  if (!node.children) return;
  const next: Node[] = [];
  for (const child of node.children) {
    if (child.type === "text" && typeof child.value === "string") {
      const parts = split(child.value);
      if (parts) {
        next.push(...parts);
        continue;
      }
    }
    walk(child);
    next.push(child);
  }
  node.children = next;
}

export function remarkCjkStrong() {
  return (tree: Node) => walk(tree);
}
