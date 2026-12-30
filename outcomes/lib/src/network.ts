// The Cardano test networks an entry can run on. Each entry names its own in
// its src/entry.ts (Entry.network), and everything that differs between the
// networks comes from there: the magic a transaction is signed for, the time
// of a slot, the Koios that is asked, the explorer the links go to, and the
// name of the results file. Addresses do not differ: both are `addr_test`.
//
// The networks are told apart by the time of slot 0, which koios.ts checks
// on every tip it reads.

export type Network = {
  /** As the results file and the texts name it; the results file is <name>.json. */
  name: 'preview' | 'preprod';
  magic: 2 | 1;
  /**
   * The POSIX time, in seconds, of slot 0 if every slot took one second:
   * a block's time less its slot. For a network that began with a Byron era
   * this is not the start in its genesis files.
   */
  slotZero: number;
  /** Koios's API, unless PQ_DEMO_KOIOS is set. */
  koios: string;
  explorer: string;
};

export const PREVIEW: Network = {
  name: 'preview',
  magic: 2,
  // Its systemStart; preview has no Byron blocks.
  slotZero: 1_666_656_000,
  koios: 'https://preview.koios.rest/api/v1',
  explorer: 'https://preview.cardanoscan.io',
};

export const PREPROD: Network = {
  name: 'preprod',
  magic: 1,
  // Its genesis files say 1654041600, and it began with 4 Byron epochs of
  // 21,600 slots of 20 seconds: 1654041600 + 86400 * 20 - 86400.
  slotZero: 1_655_683_200,
  koios: 'https://preprod.koios.rest/api/v1',
  explorer: 'https://preprod.cardanoscan.io',
};
