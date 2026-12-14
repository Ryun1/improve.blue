// Sites the maintainers are friends with, linked from the header's Challenges menu under a
// "Friends" group. web/ only: cb has no such group, so scripts/test/web-parity.sh takes the group
// out of web/'s pages before comparing.

/** A friend: its name, a line on what it is, and an https URL (`Href.external` checks it). */
export type Friend = { name: string; line: string; url: string };

export const FRIENDS: readonly Friend[] = [
  {
    name: "RSS-Gov",
    line: "Researching governance incentives for Cardano's DReps and their delegators.",
    url: "https://rssgov.xyz/index.html",
  },
];
