import { getRandomValues, randomUUID } from "expo-crypto";

/** The sync engine calls `crypto.randomUUID()`, which Hermes doesn't have. */
export function installCrypto(): void {
  const g = globalThis as { crypto?: Partial<Crypto> };
  g.crypto ??= {};
  g.crypto.randomUUID ??= randomUUID as Crypto["randomUUID"];
  g.crypto.getRandomValues ??= getRandomValues as Crypto["getRandomValues"];
}
