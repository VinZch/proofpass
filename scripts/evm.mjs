// Isolated, in-process Hardhat/EDR chain. The Solidity artifacts are compiled
// by the repository's pinned solc; this module does not download a compiler.
import { createHardhatRuntimeEnvironment } from 'hardhat/hre';
import { Wallet } from 'ethers';

export async function createLocalEvm({
  chainId = 31337,
  totalAccounts = 10,
  blockGasLimit = 12000000,
} = {}) {
  const hre = await createHardhatRuntimeEnvironment({
    networks: {
      proofpass: {
        type: 'edr-simulated',
        chainType: 'l1',
        chainId,
        hardfork: 'shanghai',
        accounts: { count: totalAccounts, mnemonic: Wallet.createRandom().mnemonic.phrase },
        blockGasLimit,
        allowBlocksWithSameTimestamp: true,
      },
    },
  });
  const connection = await hre.network.create({ network: 'proofpass' });
  const { provider } = connection;
  return {
    provider,
    request: (payload) => provider.request(payload),
    disconnect: () => connection.close(),
  };
}
