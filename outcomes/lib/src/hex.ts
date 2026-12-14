export function toHex(b: Uint8Array): string {
  return Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('hex');
}

/** Lowercase or uppercase hex digits, even in number; anything else throws. */
export function fromHex(s: string): Uint8Array {
  if (s.length % 2 !== 0) throw new Error(`hex string of odd length ${s.length}`);
  if (!/^[0-9a-fA-F]*$/.test(s)) throw new Error('hex string with a non-hex digit');
  return new Uint8Array(Buffer.from(s, 'hex'));
}
