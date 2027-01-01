import { decrypt } from '../utils/crypto';
import { toSmallestUnits } from './crypto-rate.service';

export type ExplorerCurrency = {
  code: string;
  network: string;
  decimals: number;
  contractAddress: string | null;
  explorerType: string;
  explorerBaseUrl: string;
  explorerApiKeyEnc: string | null;
  minConfirmations: number;
};

export type ExplorerVerification = {
  found: boolean;
  success: boolean;
  confirmations: number;
  receivedSmallest: bigint | null;
  toAddress: string | null;
  raw: unknown;
  error?: string;
};

function apiKey(currency: ExplorerCurrency): string | null {
  if (!currency.explorerApiKeyEnc) return null;
  try {
    return decrypt(currency.explorerApiKeyEnc);
  } catch {
    return null;
  }
}

function normalizeAddress(address: string, network: string): string {
  const trimmed = address.trim();
  if (network === 'ETH' || network === 'ERC20' || network === 'BSC' || network === 'POLYGON') {
    return trimmed.toLowerCase();
  }
  if (trimmed.toLowerCase().startsWith('bc1') || trimmed.toLowerCase().startsWith('ltc1')) {
    return trimmed.toLowerCase();
  }
  return trimmed;
}

function addressesMatch(expected: string, actual: string | null, network: string): boolean {
  if (!actual) return false;
  return normalizeAddress(expected, network) === normalizeAddress(actual, network);
}

async function fetchJson(url: string, headers?: Record<string, string>): Promise<unknown> {
  const res = await fetch(url, { headers: { Accept: 'application/json', ...headers } });
  if (!res.ok) {
    throw new Error(`Explorer returned HTTP ${res.status}`);
  }
  return res.json();
}

async function verifyMempool(currency: ExplorerCurrency, txHash: string, walletAddress: string): Promise<ExplorerVerification> {
  const base = currency.explorerBaseUrl.replace(/\/$/, '');
  const tx = (await fetchJson(`${base}/api/tx/${encodeURIComponent(txHash)}`)) as {
    status?: { confirmed?: boolean; block_height?: number };
    vout?: Array<{ scriptpubkey_address?: string; value?: number }>;
  };
  let confirmations = 0;
  if (tx.status?.confirmed && tx.status.block_height) {
    const tip = Number(await (await fetch(`${base}/api/blocks/tip/height`)).text());
    if (Number.isFinite(tip)) confirmations = Math.max(0, tip - tx.status.block_height + 1);
  }
  let received = 0n;
  let matchedTo: string | null = null;
  for (const out of tx.vout ?? []) {
    if (addressesMatch(walletAddress, out.scriptpubkey_address ?? null, currency.network)) {
      received += BigInt(out.value ?? 0);
      matchedTo = out.scriptpubkey_address ?? walletAddress;
    }
  }
  return {
    found: true,
    success: received > 0n,
    confirmations,
    receivedSmallest: received,
    toAddress: matchedTo,
    raw: tx,
  };
}

async function rpcCall(baseUrl: string, method: string, params: unknown[]): Promise<unknown> {
  const res = await fetch(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (!res.ok) throw new Error(`RPC returned HTTP ${res.status}`);
  const body = (await res.json()) as { result?: unknown; error?: { message?: string } };
  if (body.error) throw new Error(body.error.message || 'RPC error');
  return body.result;
}

function hexToBigInt(value: string | null | undefined): bigint {
  if (!value) return 0n;
  return BigInt(value);
}

async function verifyEvm(
  currency: ExplorerCurrency,
  txHash: string,
  walletAddress: string
): Promise<ExplorerVerification> {
  const key = apiKey(currency);
  const base = currency.explorerBaseUrl.replace(/\/$/, '');
  const useRpc = currency.explorerType === 'evm_rpc';

  type EvmTx = { to?: string; value?: string; blockNumber?: string | null };
  type EvmReceipt = { status?: string; logs?: Array<{ address?: string; topics?: string[]; data?: string }>; blockNumber?: string };
  let tx: EvmTx | null = null;
  let receipt: EvmReceipt | null = null;
  let tipHex: string | null = null;

  if (useRpc) {
    tx = (await rpcCall(base, 'eth_getTransactionByHash', [txHash])) as EvmTx | null;
    receipt = (await rpcCall(base, 'eth_getTransactionReceipt', [txHash])) as EvmReceipt | null;
    tipHex = (await rpcCall(base, 'eth_blockNumber', [])) as string;
  } else {
    const keyQs = key ? `&apikey=${encodeURIComponent(key)}` : '';
    const txBody = (await fetchJson(
      `${base}/api?module=proxy&action=eth_getTransactionByHash&txhash=${encodeURIComponent(txHash)}${keyQs}`
    )) as { result?: EvmTx | null };
    const receiptBody = (await fetchJson(
      `${base}/api?module=proxy&action=eth_getTransactionReceipt&txhash=${encodeURIComponent(txHash)}${keyQs}`
    )) as { result?: EvmReceipt | null };
    const tipBody = (await fetchJson(`${base}/api?module=proxy&action=eth_blockNumber${key ? `?apikey=${encodeURIComponent(key)}` : ''}`)) as {
      result?: string;
    };
    tx = txBody.result ?? null;
    receipt = receiptBody.result ?? null;
    tipHex = tipBody.result ?? null;
  }

  if (!tx) {
    return { found: false, success: false, confirmations: 0, receivedSmallest: null, toAddress: null, raw: { tx, receipt } };
  }

  const txBlock = tx.blockNumber ? Number.parseInt(tx.blockNumber, 16) : 0;
  const tip = tipHex ? Number.parseInt(tipHex, 16) : 0;
  const confirmations = txBlock > 0 && tip >= txBlock ? tip - txBlock + 1 : 0;
  const succeeded = !receipt || receipt.status === '0x1' || receipt.status === '1';

  if (currency.network === 'ERC20' || currency.contractAddress) {
    const contract = (currency.contractAddress || '').toLowerCase();
    const transferTopic = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
    let received = 0n;
    let matchedTo: string | null = null;
    for (const log of receipt?.logs ?? []) {
      if ((log.address || '').toLowerCase() !== contract) continue;
      if ((log.topics?.[0] || '').toLowerCase() !== transferTopic) continue;
      const toTopic = log.topics?.[2];
      if (!toTopic) continue;
      const toAddr = `0x${toTopic.slice(-40)}`;
      if (!addressesMatch(walletAddress, toAddr, currency.network)) continue;
      received += hexToBigInt(log.data);
      matchedTo = toAddr;
    }
    return {
      found: true,
      success: succeeded && received > 0n,
      confirmations,
      receivedSmallest: received,
      toAddress: matchedTo,
      raw: { tx, receipt },
    };
  }

  const received = hexToBigInt(tx.value);
  const matched = addressesMatch(walletAddress, tx.to ?? null, currency.network);
  return {
    found: true,
    success: succeeded && matched && received > 0n,
    confirmations,
    receivedSmallest: matched ? received : 0n,
    toAddress: tx.to ?? null,
    raw: { tx, receipt },
  };
}

async function verifyTron(
  currency: ExplorerCurrency,
  txHash: string,
  walletAddress: string
): Promise<ExplorerVerification> {
  const key = apiKey(currency);
  const headers = key ? { 'TRON-PRO-API-KEY': key } : undefined;
  const base = currency.explorerBaseUrl.replace(/\/$/, '');
  const tx = (await fetchJson(`${base}/v1/transactions/${encodeURIComponent(txHash)}`, headers)) as {
    data?: Array<{
      ret?: Array<{ contractRet?: string }>;
      blockNumber?: number;
      raw_data?: { contract?: Array<{ parameter?: { value?: { amount?: number; to_address?: string; contract_address?: string } } }> };
    }>;
  };
  const info = (await fetchJson(`${base}/wallet/gettransactioninfobyid?value=${encodeURIComponent(txHash)}`, headers).catch(() => ({}))) as {
    blockNumber?: number;
    receipt?: { result?: string };
  };

  const row = tx.data?.[0];
  if (!row) {
    return { found: false, success: false, confirmations: 0, receivedSmallest: null, toAddress: null, raw: tx };
  }

  let tip = 0;
  try {
    const nowBlock = (await fetchJson(`${base}/wallet/getnowblock`, headers)) as {
      block_header?: { raw_data?: { number?: number } };
    };
    tip = nowBlock.block_header?.raw_data?.number ?? 0;
  } catch {
    tip = 0;
  }
  const blockNumber = info.blockNumber ?? row.blockNumber ?? 0;
  const confirmations = blockNumber > 0 && tip >= blockNumber ? tip - blockNumber + 1 : 0;
  const succeeded = (row.ret?.[0]?.contractRet ?? info.receipt?.result ?? 'SUCCESS') === 'SUCCESS';

  if (currency.network === 'TRC20' || currency.contractAddress) {
    const events = (await fetchJson(
      `${base}/v1/transactions/${encodeURIComponent(txHash)}/events`,
      headers
    ).catch(() => ({ data: [] }))) as {
      data?: Array<{ contract_address?: string; event_name?: string; result?: Record<string, string> }>;
    };
    let received = 0n;
    let matchedTo: string | null = null;
    for (const event of events.data ?? []) {
      if (event.event_name && event.event_name !== 'Transfer') continue;
      const to = event.result?.to || event.result?.['1'];
      const value = event.result?.value || event.result?.['2'];
      if (!to || !value) continue;
      if (!addressesMatch(walletAddress, to, currency.network)) continue;
      received += BigInt(value);
      matchedTo = to;
    }
    return {
      found: true,
      success: succeeded && received > 0n,
      confirmations,
      receivedSmallest: received,
      toAddress: matchedTo,
      raw: { tx, events, info },
    };
  }

  const value = row.raw_data?.contract?.[0]?.parameter?.value;
  const amount = BigInt(value?.amount ?? 0);
  return {
    found: true,
    success: succeeded && amount > 0n,
    confirmations,
    receivedSmallest: amount,
    toAddress: walletAddress,
    raw: { tx, info },
    error: undefined,
  };
}

export async function verifyOnExplorer(
  currency: ExplorerCurrency,
  txHash: string,
  walletAddress: string
): Promise<ExplorerVerification> {
  const hash = txHash.trim();
  try {
    if (currency.explorerType === 'mempool') {
      return await verifyMempool(currency, hash, walletAddress);
    }
    if (currency.explorerType === 'trongrid') {
      return await verifyTron(currency, hash, walletAddress);
    }
    return await verifyEvm(currency, hash, walletAddress);
  } catch (err) {
    return {
      found: false,
      success: false,
      confirmations: 0,
      receivedSmallest: null,
      toAddress: null,
      raw: null,
      error: err instanceof Error ? err.message : 'Explorer lookup failed',
    };
  }
}

export function amountMeetsInvoice(
  receivedSmallest: bigint,
  expectedAmount: string,
  decimals: number,
  tolerancePercent: number
): boolean {
  const expected = toSmallestUnits(expectedAmount, decimals);
  if (expected <= 0n) return false;
  const bps = BigInt(Math.max(0, Math.round(tolerancePercent * 100)));
  const minAccepted = expected - (expected * bps) / 10000n;
  return receivedSmallest >= minAccepted;
}

export { addressesMatch };
