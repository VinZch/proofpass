// @ts-check
// One entry per credential keeps independent tabs from overwriting unrelated drafts.
import { is32 } from '../chain/protocol.js';

/**
 * @template {import('./types.js').CredentialPayload} P
 * @param {import('./types.js').RegistryConfig} config
 * @param {(pkg: import('./types.js').CredentialPackage<P>, config: import('./types.js').RegistryConfig) => unknown} validate
 */
export function credentialDrafts(config, validate, storage = () => window.localStorage) {
  const prefix = `proofpass:drafts:${config.chainId}:${config.registryAddress?.toLowerCase()}:`;
  const key = (pkg) => prefix + pkg.payload.credentialId;
  const read = (store, name) => {
    const value = JSON.parse(store.getItem(name) || 'null');
    if (!value) return null;
    validate(value.pkg, config);
    if (key(value.pkg) !== name) throw new Error('草稿编号与保存位置不匹配');
    return value;
  };
  function write(pkg, update) {
    const store = storage();
    const name = key(pkg);
    const previous = read(store, name);
    const entry = { ...previous, pkg, savedAt: previous?.savedAt ?? Date.now(), ...update };
    store.setItem(name, JSON.stringify(entry));
    return entry;
  }
  return {
    /** @param {import('./types.js').CredentialPackage<P>} pkg */
    prepare(pkg) {
      validate(pkg, config);
      try {
        return write(pkg, { state: 'prepared' });
      } catch (cause) {
        throw new Error('浏览器无法保存草稿，交易尚未发送。请恢复本地存储权限后重试。', { cause });
      }
    },
    /** @param {import('./types.js').CredentialPackage<P>} pkg @param {import('./types.js').TransactionResult} entry */
    progress(pkg, entry) {
      if (!is32(entry.transactionHash)) {
        if (entry.state === '待钱包批准') return write(pkg, { state: 'submitting' });
        if (entry.state === '用户拒绝') return write(pkg, { state: 'prepared' });
        return;
      }
      const store = storage();
      const previous = read(store, key(pkg));
      const state = entry.confirmed
        ? entry.receiptStatus === '0x0'
          ? 'failed'
          : 'confirmed'
        : previous?.state === 'confirmed'
          ? 'confirmed'
          : 'pending';
      const value =
        state === 'confirmed' && entry.confirmed
          ? { ...pkg, receipt: entry }
          : (previous?.pkg ?? pkg);
      return write(value, { state, txHash: entry.transactionHash });
    },
    confirmRecord(pkg) {
      return write(pkg, { state: 'confirmed' });
    },
    entries() {
      const store = storage();
      const entries = [];
      for (let index = 0; index < store.length; index++) {
        const name = store.key(index);
        if (!name?.startsWith(prefix)) continue;
        try {
          const entry = read(store, name);
          if (entry) entries.push(entry);
        } catch {
          // A damaged entry cannot prevent other credentials from being recovered.
        }
      }
      return entries.sort((a, b) => b.savedAt - a.savedAt);
    },
  };
}

export async function recoverDraft(entry, drafts, adapter, verify) {
  if (entry.txHash) {
    try {
      const result = await adapter.checkTransaction(entry.txHash, entry.pkg.payload.issuer);
      if (result.confirmed) {
        return {
          pkg: drafts.progress(entry.pkg, result).pkg,
          message: '登记交易已确认，可下载凭证。',
        };
      }
    } catch (error) {
      if (error.confirmed && error.receiptStatus === '0x0') {
        drafts.progress(entry.pkg, error);
        return { pkg: entry.pkg, message: '该登记交易执行失败，草稿仍可下载。' };
      }
      throw error;
    }
  }
  // A page may close before the wallet returns a hash. The original salted
  // payload can still be checked against the registry without resubmitting.
  const result = await verify(entry.pkg);
  if (result.integrity === true || result.integrity === '匹配') {
    drafts.confirmRecord(entry.pkg);
    return { pkg: entry.pkg, message: '链上登记与草稿匹配，可下载凭证。' };
  }
  return { pkg: entry.pkg, message: '尚未找到与草稿匹配的登记。请稍后重查。' };
}
