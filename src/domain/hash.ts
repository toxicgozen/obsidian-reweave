export function contentHash(markdown: string): string {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(markdown)) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, '0');
}
