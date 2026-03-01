import { db } from "../db";

type TxRow = {
  id: number;
  hash: string;
  timestamp: string;
  sender: string | null;
  target: string | null;
  amount_mutez: number;
  entrypoint: string | null;
  tx_category: string | null;
  marketplace: string | null;
};

type Lot = {
  address: string;
  amountMutez: number;
  acquiredAt: string;
  hop: number;
};

export function traceFifoFlow(
  seedAddress: string,
  amountMutez: number,
  maxHops = 4,
  maxEdges = 1200
): {
  seedAddress: string;
  inputAmountMutez: number;
  inputAmountXtz: number;
  maxHops: number;
  exploredLots: number;
  edges: Array<{
    from: string;
    to: string;
    amountMutez: number;
    amountXtz: number;
    txId: number;
    hash: string;
    timestamp: string;
    hop: number;
    entrypoint: string | null;
    txCategory: string | null;
    marketplace: string | null;
  }>;
  residuals: Array<{ address: string; amountMutez: number; amountXtz: number; hop: number }>;
  uniqueWallets: string[];
} {
  const normalizedSeed = seedAddress.toLowerCase();
  const startAmount = Math.max(0, Math.floor(amountMutez));

  const selectOutgoing = db.prepare(
    `
      SELECT id, hash, timestamp, sender, target, amount_mutez, entrypoint, tx_category, marketplace
      FROM raw_tzkt_transactions
      WHERE lower(sender) = ?
        AND timestamp >= ?
        AND amount_mutez > 0
      ORDER BY timestamp ASC, id ASC
      LIMIT 3000
    `
  );

  const edges: Array<{
    from: string;
    to: string;
    amountMutez: number;
    amountXtz: number;
    txId: number;
    hash: string;
    timestamp: string;
    hop: number;
    entrypoint: string | null;
    txCategory: string | null;
    marketplace: string | null;
  }> = [];

  const residuals: Array<{ address: string; amountMutez: number; amountXtz: number; hop: number }> = [];
  const queue: Lot[] = [{ address: normalizedSeed, amountMutez: startAmount, acquiredAt: "1970-01-01T00:00:00Z", hop: 0 }];
  const wallets = new Set<string>([normalizedSeed]);

  let exploredLots = 0;
  while (queue.length > 0 && edges.length < maxEdges) {
    const lot = queue.shift();
    if (!lot) {
      break;
    }

    exploredLots += 1;
    let remaining = lot.amountMutez;
    if (remaining <= 0) {
      continue;
    }

    const outgoing = selectOutgoing.all(lot.address, lot.acquiredAt) as TxRow[];
    if (!outgoing.length) {
      residuals.push({ address: lot.address, amountMutez: remaining, amountXtz: remaining / 1_000_000, hop: lot.hop });
      continue;
    }

    for (const tx of outgoing) {
      if (remaining <= 0 || edges.length >= maxEdges) {
        break;
      }
      if (!tx.target || !tx.amount_mutez || tx.amount_mutez <= 0) {
        continue;
      }

      const allocation = Math.min(remaining, tx.amount_mutez);
      if (allocation <= 0) {
        continue;
      }

      const target = tx.target.toLowerCase();
      edges.push({
        from: lot.address,
        to: target,
        amountMutez: allocation,
        amountXtz: allocation / 1_000_000,
        txId: tx.id,
        hash: tx.hash,
        timestamp: tx.timestamp,
        hop: lot.hop + 1,
        entrypoint: tx.entrypoint,
        txCategory: tx.tx_category,
        marketplace: tx.marketplace,
      });
      wallets.add(target);
      remaining -= allocation;

      if (lot.hop + 1 <= maxHops) {
        queue.push({
          address: target,
          amountMutez: allocation,
          acquiredAt: tx.timestamp,
          hop: lot.hop + 1,
        });
      }
    }

    if (remaining > 0) {
      residuals.push({ address: lot.address, amountMutez: remaining, amountXtz: remaining / 1_000_000, hop: lot.hop });
    }
  }

  return {
    seedAddress: normalizedSeed,
    inputAmountMutez: startAmount,
    inputAmountXtz: startAmount / 1_000_000,
    maxHops,
    exploredLots,
    edges,
    residuals,
    uniqueWallets: Array.from(wallets),
  };
}
