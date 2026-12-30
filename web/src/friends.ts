// Sites the maintainers are friends with, linked from the header's "More challenges" menu.

/** A friend: its name, a line on what it is, and an https URL (`Href.external` checks it). */
export type Friend = { name: string; line: string; url: string };

export const FRIENDS: readonly Friend[] = [
  {
    name: "RSS-Gov",
    line: "Researching governance incentives for Cardano's DReps and their delegators.",
    url: "https://rssgov.xyz/",
  },
  {
    name: "Gigsy",
    line: "Small Cardano smart contracts to write in any language, then make cheaper than everyone else's.",
    url: "https://gigsy-demo.vercel.app/challenges",
  },
];
