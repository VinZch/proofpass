// 链上适配器：本地演示、真实测试网两种实现。
// RPC / 部署校验 / 交易状态机拆到 rpc.js、deployment.js、transaction.js；
// 本文件只保留对外接口与业务方法。
import { Interface } from './vendor/ethers.js';
import { isAddress, is32 } from './protocol.js';
import { createFetchProvider, rpcQuantity } from './rpc.js';
import { guardTestnet, verifyDeploymentInfo } from './deployment.js';
import {
  readTransactionResult,
  sendTransaction,
  transactionContext,
  transactionError,
} from './transaction.js';

// 兼容旧导入路径：upgrade/adapter.js 仍从 './adapters.js' 取 rpcQuantity。
export { rpcQuantity };

export class LedgerAdapter {
  issue() {
    throw new Error('Not implemented');
  }
  getRecord() {
    throw new Error('Not implemented');
  }
  revoke() {
    throw new Error('Not implemented');
  }
  getReceipt() {
    throw new Error('Not implemented');
  }
  getDeploymentInfo() {
    throw new Error('Not implemented');
  }
}

// 明确标记的演示存储；真实测试网应用不会实例化它。
export class LocalDemoAdapter extends LedgerAdapter {
  constructor() {
    super();
    this.records = new Map();
  }
  async issue(issuer, id, digest, validUntil) {
    const key = issuer + ':' + id;
    if (this.records.has(key)) throw new Error('重复 ID');
    this.records.set(key, { commitment: digest, validUntil, revoked: false });
    return { mode: 'local-demo', confirmedOnChain: false };
  }
  async getRecord(issuer, id) {
    return { mode: 'local-demo', ...this.records.get(issuer + ':' + id) };
  }
  async revoke(issuer, id) {
    const record = this.records.get(issuer + ':' + id);
    if (!record) throw new Error('未登记');
    record.revoked = true;
  }
  async getReceipt() {
    return null;
  }
  async getDeploymentInfo() {
    return { mode: 'local-demo', confirmedOnChain: false };
  }
}

export class TestnetContractAdapter extends LedgerAdapter {
  constructor(
    config,
    abi,
    {
      readProvider,
      secondaryProvider,
      wallet,
      onProgress = () => {},
      timeoutMs = 15000,
      pollMs = 2000,
    } = {},
  ) {
    super();
    this.config = Object.freeze({ ...config });
    this.abi = new Interface(abi);
    this.wallet = wallet;
    this.onProgress = onProgress;
    this.timeoutMs = timeoutMs;
    this.pollMs = pollMs;
    this.busy = false;
    this.readProvider =
      readProvider || (config.rpcUrl ? createFetchProvider(config.rpcUrl, timeoutMs) : wallet);
    this.secondaryProvider =
      secondaryProvider ||
      (config.secondaryRpcUrl
        ? createFetchProvider(config.secondaryRpcUrl, Math.min(6000, timeoutMs))
        : null);
  }

  async rpc(method, params = [], provider = this.readProvider) {
    if (!provider) throw new Error('未配置 RPC；请连接测试网钱包或配置只读 RPC');
    let timer;
    try {
      return await Promise.race([
        provider.request({ method, params }),
        new Promise((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error(
                  `RPC 超时（${provider === this.wallet ? '钱包' : '只读节点'} / ${method}），无法确认链上状态`,
                ),
              ),
            this.timeoutMs,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async guard(provider = this.readProvider) {
    return guardTestnet(this, provider);
  }

  async getDeploymentInfo({ cache = false } = {}) {
    const provider = this.readProvider;
    const verified = this.verifiedDeployment;
    if (
      cache &&
      verified?.provider === provider &&
      verified.witness === this.secondaryProvider &&
      Date.now() < verified.until
    ) {
      await this.guard(provider);
      return verified.info;
    }
    const info = await verifyDeploymentInfo(this);
    this.verifiedDeployment = {
      provider,
      witness: this.secondaryProvider,
      info,
      until: Date.now() + 120000,
    };
    return info;
  }

  async call(name, args, block = 'latest') {
    const request = [
      { to: this.config.registryAddress, data: this.abi.encodeFunctionData(name, args) },
      block,
    ];
    const primary = this.rpc('eth_call', request);
    const pinned = typeof block === 'object' && block !== null;
    const witness =
      pinned && this.secondaryProvider
        ? this.rpc('eth_call', request, this.secondaryProvider).catch((cause) => {
            throw Object.assign(new Error('第二个 RPC 无法确认同一区块，请稍后重查。', { cause }), {
              code: 'RPC_WITNESS',
            });
          })
        : null;
    const [data, second] = await Promise.all([primary, witness]);
    if (
      witness &&
      (typeof data !== 'string' ||
        typeof second !== 'string' ||
        data.toLowerCase() !== second.toLowerCase())
    )
      throw Object.assign(new Error('两个 RPC 的链上记录不一致，请稍后重查。'), {
        code: 'RPC_DISAGREEMENT',
      });
    return this.abi.decodeFunctionResult(name, data);
  }

  blockReference(block) {
    return { blockHash: block.hash, requireCanonical: true };
  }

  async latestBlock() {
    let [block, other] = await Promise.all([
      this.rpc('eth_getBlockByNumber', ['latest', false]),
      this.secondaryProvider
        ? Promise.all([
            this.guard(this.secondaryProvider),
            this.rpc('eth_getBlockByNumber', ['latest', false], this.secondaryProvider),
          ]).then(([, latest]) => latest)
        : null,
    ]);
    if (this.secondaryProvider) {
      const common = Math.min(rpcQuantity(block?.number) ?? -1, rpcQuantity(other?.number) ?? -1);
      if (common < 0) throw new Error('无法取得两个 RPC 的共同区块。');
      const tag = '0x' + common.toString(16);
      const [firstBlock, secondBlock] = await Promise.all([
        rpcQuantity(block.number) === common
          ? block
          : this.rpc('eth_getBlockByNumber', [tag, false]),
        rpcQuantity(other?.number) === common
          ? other
          : this.rpc('eth_getBlockByNumber', [tag, false], this.secondaryProvider),
      ]);
      if (
        !firstBlock ||
        rpcQuantity(firstBlock.number) !== common ||
        rpcQuantity(secondBlock?.number) !== common ||
        firstBlock.hash !== secondBlock.hash ||
        rpcQuantity(firstBlock.timestamp) !== rpcQuantity(secondBlock.timestamp)
      )
        throw Object.assign(new Error('两个 RPC 的规范区块不一致，请稍后重查。'), {
          code: 'RPC_DISAGREEMENT',
        });
      block = firstBlock;
    }
    const timestamp = rpcQuantity(block?.timestamp);
    const now = Date.now() / 1000;
    if (
      !is32(block?.hash) ||
      rpcQuantity(block?.number) === null ||
      timestamp === null ||
      timestamp <= 0 ||
      now - timestamp > (this.config.maxBlockAgeSeconds ?? 300) ||
      timestamp > now + 60
    )
      throw Object.assign(new Error('区块过旧或时间异常，无法确认最新状态'), {
        code: 'STALE_BLOCK',
      });
    return block;
  }

  async confirmBlock(block) {
    const checked = await this.rpc('eth_getBlockByNumber', [block.number, false]);
    if (checked?.hash !== block.hash || rpcQuantity(checked?.number) !== rpcQuantity(block.number))
      throw Object.assign(new Error('查询期间区块重组，请重新查询'), { code: 'REORG' });
  }

  async withReadContext(operation, { signal, assertCurrent } = {}) {
    const check = () => {
      signal?.throwIfAborted();
      assertCurrent?.();
    };
    check();
    await this.getDeploymentInfo({ cache: true });
    const block = await this.latestBlock();
    const blockTimestamp = rpcQuantity(block.timestamp);
    const cache = new Map();
    const context = {
      signal,
      reference: this.blockReference(block),
      query: {
        mode: this.config.mode,
        chainId: this.config.chainId,
        registryAddress: this.config.registryAddress,
        blockNumber: rpcQuantity(block.number),
        blockHash: block.hash,
        blockTimestamp,
        at: new Date().toISOString(),
      },
      read(key, operation) {
        check();
        if (!cache.has(key)) {
          cache.set(
            key,
            Promise.resolve()
              .then(operation)
              .catch((error) => {
                cache.delete(key);
                throw error;
              }),
          );
        }
        return cache.get(key);
      },
    };
    try {
      check();
      const result = await operation(context);
      check();
      await this.confirmBlock(block);
      check();
      if (Date.now() / 1000 - blockTimestamp > (this.config.maxBlockAgeSeconds ?? 300))
        throw Object.assign(new Error('查询期间区块已过旧，请重新查询'), { code: 'STALE_BLOCK' });
      return result;
    } finally {
      cache.clear();
    }
  }

  async getRecord(issuer, id) {
    if (!isAddress(issuer) || !is32(id)) throw new Error('查询参数无效');
    return this.withReadContext(async ({ reference, query }) => {
      const [[record], [issuerEnabled]] = await Promise.all([
        this.call('getRecord', [issuer, id], reference),
        this.call('issuers', [issuer], reference),
      ]);
      const exists = is32(record.commitment);
      const revokedAt =
        this.config.registryVersion === 3 && exists && record.revoked
          ? Number((await this.call('revokedAt', [issuer, id], reference))[0])
          : null;
      return {
        revokedAt,
        exists,
        commitment: record.commitment,
        registeredAt: Number(record.registeredAt),
        validUntil: Number(record.validUntil),
        revoked: record.revoked,
        issuerEnabled,
        blockTimestamp: query.blockTimestamp,
        query,
      };
    });
  }

  async connect() {
    await this.getDeploymentInfo();
    if (!this.wallet) throw new Error('未检测到测试网钱包');
    const wallet = this.wallet;
    // 先取得授权，再查询未连接扩展的网络；钱包批准没有 RPC 超时。
    const [account] = await wallet.request({ method: 'eth_requestAccounts', params: [] });
    if (!account) throw new Error('钱包没有账户');
    await this.guard(wallet);
    // 首次授权可能触发 accountsChanged，应在授权/网络检查之后比较真实账户。
    const [current] = await this.rpc('eth_accounts', [], wallet);
    if (this.wallet !== wallet || !current || current.toLowerCase() !== account.toLowerCase())
      throw new Error('账户已变化，请重新连接');
    return current.toLowerCase();
  }

  async role(account) {
    const [[admin], [issuer]] = await Promise.all([
      this.call('admin', []),
      this.call('issuers', [account]),
    ]);
    return admin.toLowerCase() === account.toLowerCase()
      ? '管理员' + (issuer ? ' / 签发方' : '')
      : issuer
        ? '签发方'
        : '只读审核员';
  }

  async getReceipt(hash) {
    return this.rpc('eth_getTransactionReceipt', [hash]);
  }

  transactionContext(hash, account) {
    return transactionContext(this.config, hash, account);
  }

  async _readTransactionResult(hash, expectedAccount) {
    return readTransactionResult({
      rpc: this.rpc.bind(this),
      getReceipt: this.getReceipt.bind(this),
      config: this.config,
      abi: this.abi,
      hash,
      expectedAccount,
    });
  }

  async checkTransaction(hash, expectedAccount) {
    const context = this.transactionContext(hash, expectedAccount);
    try {
      if (!is32(hash?.toLowerCase())) throw new Error('交易哈希格式错误');
      if (expectedAccount && !isAddress(expectedAccount.toLowerCase()))
        throw new Error('交易发送者格式错误');
      await this.getDeploymentInfo();
      return await this._readTransactionResult(hash, expectedAccount);
    } catch (error) {
      throw transactionError(error, context);
    }
  }

  async send(name, args, expectedAccount, onTransaction) {
    return sendTransaction(this, name, args, expectedAccount, onTransaction);
  }

  issue(issuer, id, digest, validUntil, onTransaction) {
    return this.send('issue', [id, digest, validUntil], issuer, onTransaction);
  }

  revoke(issuer, id) {
    return this.send('revoke', [id], issuer);
  }

  setIssuer(address, enabled, account) {
    return this.send('setIssuer', [address, enabled], account);
  }
}
