import path from "node:path";

export type MarketplaceConfig = {
  name: string;
  contracts: string[];
  buyEntrypoints: string[];
  listEntrypoints: string[];
  offerEntrypoints: string[];
};

export const MARKETPLACES: MarketplaceConfig[] = [
  {
    name: "objkt",
    contracts: [
      "KT1RJ6PbjHpwc3M5rw5s2Nbmefwbuwbdxt3",
      "KT1FvqJwEDWb1Gwc55Jd1juTHhVzrAEt1n6b",
      "KT1WvzYHCNBvDSdwafTHv7nJ1dWmZ8GCYuuC",
      "KT1Xjap1TwmDR1d8yEd8ErkraAj2mbdMrPZY",
      "KT1SwbTqhSKF6Pdokiu1K4Fpi17ahPPzmt1X",
      "KT1NzD6ALgjzr86pZ2uiHN762Aizx3QbRdDE",
      "KT1XjcRq5MLAzMKQ3UHsrue2SeU2NbxUrzmU",
      "KT18iSHoRW1iogamADWwQSDoZa3QkN4izkqj",
      "KT1ET45vnyEFMLS9wX1dYHEs9aCN3twDEiQw",
      "KT1FvqJwEDWb1Gwc55Jd1jjTHRVWbYKUUpyq",
    ],
    buyEntrypoints: ["collect", "buy", "fulfill_ask"],
    listEntrypoints: ["ask", "create_ask", "swap", "list"],
    offerEntrypoints: ["fulfill_offer", "accept_offer", "offer"],
  },
  {
    name: "teia",
    contracts: [
      "KT1Hkg5qeNhfwpKW4fXvq7HGZB9z2EnmCCA9",
      "KT1PHubm9HtyQEJ4BBpMTVomq6mhbfNZ9z5w",
      "KT1HbQepzV1nVGg8QVznG7z4RcHseD5kwqBn",
    ],
    buyEntrypoints: ["collect"],
    listEntrypoints: ["swap", "list"],
    offerEntrypoints: ["offer", "accept_offer"],
  },
  {
    name: "fxhash",
    contracts: [
      "KT1KEa8z6vWXDJrVqtMrAeDVzsvxat3kHaCE",
      "KT1U6EHmKxyt1a5uEYu5hNM8k1WPhK8N1rDz",
      "KT1GbyoDi7H1sfXmimXpptZJuCdHMh66WS9u",
      "KT1Xo5B7PNBAeynZPmca4bRh6LQow4og1Zb9",
    ],
    buyEntrypoints: ["collect", "buy", "fulfill_ask"],
    listEntrypoints: ["list", "ask", "swap"],
    offerEntrypoints: ["offer", "fulfill_offer", "accept_offer"],
  },
  {
    name: "versum",
    contracts: [
      "KT1GyRAJNdizF1nojQz62uGYkx8WFRUJm9X5",
      "KT1LjmAdYQCLBjwv4S2oFkEzyHVkomAf5MrW",
    ],
    buyEntrypoints: ["collect", "buy"],
    listEntrypoints: ["list", "swap", "ask"],
    offerEntrypoints: ["offer", "accept_offer"],
  },
  {
    name: "akaswap",
    contracts: ["KT1EpGgjQs73QfFJs9B7FZL2haY4R37j5PG2"],
    buyEntrypoints: ["collect", "buy"],
    listEntrypoints: ["swap", "list", "ask"],
    offerEntrypoints: ["offer", "accept_offer"],
  },
];

export const TZKT_BASE_URL = process.env.TZKT_BASE_URL || "https://api.tzkt.io/v1";
export const OBJKT_GRAPHQL = process.env.OBJKT_GRAPHQL || "https://data.objkt.com/v3/graphql";
export const TEIA_GRAPHQL = process.env.TEIA_GRAPHQL || "https://teztok.teia.rocks/v1/graphql";
export const COINGECKO_BASE_URL = process.env.COINGECKO_BASE_URL || "https://api.coingecko.com/api/v3";
export const COINGECKO_API_KEY = process.env.COINGECKO_API_KEY || "";
export const COINGECKO_SYNC_DAYS = Number(process.env.COINGECKO_SYNC_DAYS || 365);
export const CRYPTOCOMPARE_BASE_URL = process.env.CRYPTOCOMPARE_BASE_URL || "https://min-api.cryptocompare.com";
export const XTZ_ICO_DAY = process.env.XTZ_ICO_DAY || "2017-07-01";

export const APP_PORT = Number(process.env.PORT || 3210);
export const DB_PATH = process.env.GUIDANCE_DB_PATH || path.join(process.cwd(), "data", "guidance.db");

export const SYNC_SCHEDULE_ENABLED = (process.env.GUIDANCE_SYNC_SCHEDULE_ENABLED || "false").toLowerCase() === "true";
export const SYNC_INTERVAL_MINUTES = Number(process.env.GUIDANCE_SYNC_INTERVAL_MINUTES || 30);
export const SCHEDULE_TZKT_HOURS = Number(process.env.GUIDANCE_SCHEDULE_TZKT_HOURS || 2);
export const SCHEDULE_OBJKT_HOURS = Number(process.env.GUIDANCE_SCHEDULE_OBJKT_HOURS || 2);

export const RETENTION_SCHEDULE_ENABLED =
  (process.env.GUIDANCE_RETENTION_SCHEDULE_ENABLED || "false").toLowerCase() === "true";
export const RETENTION_INTERVAL_HOURS = Number(process.env.GUIDANCE_RETENTION_INTERVAL_HOURS || 24);
export const RETENTION_KEEP_DAYS = Number(process.env.GUIDANCE_RETENTION_KEEP_DAYS || 180);

export const KNOWN_CEX_ADDRESSES: string[] = [
  "tz1hTFcQk2KJRPzZyHkCwbj7E1zY1xBkiHsk",
  "tz1YgDUQV2eXm8pUWNz3S5aWP86iFzNp4jnD",
  "tz1Kf25fX1VdmYGSEzwFy1wNmkbSEZ2V9LYU",
  "tz1irJKkXS2DBWkU1NnmFQx1c1L7pbGg4yhk",
  "KT1EgpBXzhHbjMwdsSNasjUT5G99THef9pyG",
  "KT1RfPAUW8JCcG54TG3Xxsoo3FKU1kvKiGbY",
  "tz1gfArv665EUkSg2ojMBzcbfwuPxAvqPvjo",
  "tz1hRTppkUow3wQNcj9nZ9s5sne6P5M5bFZ4",
  "tz1S8MNvuFEUsWgjHvi3AxibRBf388NhT1q2",
  "tz1aWXP237BLwNHJcCD4b3DutCevhqq2T1Z9",
  "tz1Q3jvYU9knekDYJfyvj3GjUy6898MNjvb2",
  "tz2WDATNYnp7FdsmuZDYSidioZqeoLNZqXvE",
  "tz1beW9AVJjE9QpTGYVPdtZCF5w1NPknMJ3T",
  "tz1NortRftucvAkD1J58L32EhSVrQEWJCEnB",
  "tz1e42w8ZaGAbM3gucbBy8iRypdbnqUj7oWY",
  "tz1MDhGTfMQjtMYFXeasKzRWFSLzsmJXMCMD",
  "tz1R2GnBudU97Ng2izMFkzPSVpCjdvnfopgM",
  "tz1TgK3oaBaqcCHankT97AUNMjcs87Tfj5vb",
  "tz1iQPKkeGSiHxsvHxcfPUH5dVR4x4qWEsYT",
  "tz1L7dCLBJEpRWjAHaXhMwfXhKUbRPHpUP98",
  "tz1Wc6gvCJR9FqhGLtPJrE6mbUMEdsCqhLwY",
].map((a) => a.toLowerCase());

export function getAllMarketplaceContracts(): string[] {
  return [...new Set(MARKETPLACES.flatMap((m) => m.contracts))];
}

const MARKETPLACE_CREATORS: Record<string, string> = {
  tz1twrpxug3t3rr9nr5eqsbegjmwimcobjkt: "objkt",
  tz1fepn7jzscybqcdhpm63hzh9g2ytqk4tpv: "fxhash",
  tz1rssrimwo3b8tpcajinjqbd3mfhuwegxod: "teia",
  tz1y1j7fk1x9rrv2vdpz5bxou7sszf8w1rnk: "teia",
};

export function getAllEntrypoints(): string[] {
  return [...new Set(MARKETPLACES.flatMap((m) => [...m.buyEntrypoints, ...m.listEntrypoints, ...m.offerEntrypoints]))];
}

export function marketplaceByContract(contract: string | null | undefined): string | null {
  if (!contract) {
    return null;
  }
  const lower = contract.toLowerCase();
  for (const m of MARKETPLACES) {
    if (m.contracts.some((c) => c.toLowerCase() === lower)) {
      return m.name;
    }
  }
  return null;
}

export function marketplaceByCreator(creator: string | null | undefined): string | null {
  if (!creator) {
    return null;
  }
  return MARKETPLACE_CREATORS[creator.toLowerCase()] || null;
}

export function isKnownCexAddress(address: string | null | undefined): boolean {
  if (!address) return false;
  return KNOWN_CEX_ADDRESSES.includes(address.toLowerCase());
}
