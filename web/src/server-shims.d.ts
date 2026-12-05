// The browser bundle imports ../../server/council/mention.ts (parseMention), which has a type-only import from
// server/util.ts. TypeScript still checks util.ts, so declare the two node:crypto members it uses instead of
// pulling all Node types into browser code. Nothing from util.ts is bundled.
declare module "node:crypto" {
  export function randomUUID(): string;
  export function createHash(algorithm: string): {
    update(data: string | Uint8Array): { digest(encoding: "hex"): string };
  };
}
