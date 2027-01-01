export type CurrencyPreset = {
  code: string;
  name: string;
  network: string;
  decimals: number;
  contractAddress: string;
  explorerType: 'mempool' | 'etherscan' | 'evm_rpc' | 'trongrid';
  explorerBaseUrl: string;
  minConfirmations: number;
  coingeckoId: string;
};

export const CURRENCY_PRESETS: CurrencyPreset[] = [
  { code: 'BTC', name: 'Bitcoin', network: 'BTC', decimals: 8, contractAddress: '', explorerType: 'mempool', explorerBaseUrl: 'https://mempool.space', minConfirmations: 1, coingeckoId: 'bitcoin' },
  { code: 'ETH', name: 'Ethereum', network: 'ETH', decimals: 18, contractAddress: '', explorerType: 'etherscan', explorerBaseUrl: 'https://api.etherscan.io', minConfirmations: 3, coingeckoId: 'ethereum' },
  { code: 'USDT', name: 'Tether USD (ERC-20)', network: 'ERC20', decimals: 6, contractAddress: '0xdAC17F958D2ee523a2206206994597C13D831ec7', explorerType: 'etherscan', explorerBaseUrl: 'https://api.etherscan.io', minConfirmations: 3, coingeckoId: 'tether' },
  { code: 'USDT', name: 'Tether USD (TRC-20)', network: 'TRC20', decimals: 6, contractAddress: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', explorerType: 'trongrid', explorerBaseUrl: 'https://api.trongrid.io', minConfirmations: 1, coingeckoId: 'tether' },
  { code: 'LTC', name: 'Litecoin', network: 'LTC', decimals: 8, contractAddress: '', explorerType: 'mempool', explorerBaseUrl: 'https://litecoinspace.org', minConfirmations: 2, coingeckoId: 'litecoin' },
];
