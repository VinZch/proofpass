import { TestnetContractAdapter } from '../chain/adapters.js';
import { is32, isAddress } from '../chain/protocol.js';
import { ZERO } from './protocol.js';
const orgPlain = (o) => ({
  key: o.key.toLowerCase(),
  epoch: Number(o.epoch),
  revision: Number(o.revision),
  enabled: o.enabled,
});
const recordPlain = (r) => ({
  commitment: r.commitment,
  registeredAt: Number(r.registeredAt),
  validUntil: Number(r.validUntil),
  issuedBy: r.issuedBy.toLowerCase(),
  keyEpoch: Number(r.keyEpoch),
  previousId: r.previousId,
  replacedBy: r.replacedBy,
  revokedAt: Number(r.revokedAt),
  revocationKind: Number(r.revocationKind),
  reasonHash: r.reasonHash,
});
export class GovernedAdapter extends TestnetContractAdapter {
  async guard(provider = this.readProvider) {
    if (this.config.mode !== 'local-evm') return super.guard(provider);
    // Local mode is an explicit different chain, never a Sepolia simulation claim.
    if (
      this.config.chainId !== 31337 ||
      !isAddress(this.config.registryAddress) ||
      !is32(this.config.runtimeCodeHash) ||
      !is32(this.config.deploymentTxHash)
    )
      throw new Error('本机部署配置错误');
    if (Number(BigInt(await this.rpc('eth_chainId', [], provider))) !== 31337)
      throw new Error('本机测试链不匹配');
  }
  get atomicGovernance() {
    return this.config.governanceVersion === 3;
  }
  async readInstitutionAt(context, institution) {
    if (!is32(institution)) throw new Error('请填写完整机构编号。');
    return context.read(`institution:${institution}`, async () =>
      orgPlain(await this.call('institutions', [institution], context.reference)),
    );
  }

  async readAt(context, institution, id) {
    if (!is32(institution) || !(is32(id) || id === ZERO))
      throw new Error('机构编号或凭证编号格式有误，请复制并填写完整编号。');
    const [org, r] = await Promise.all([
      this.readInstitutionAt(context, institution),
      context.read(`record:${institution}:${id}`, async () => {
        const [record] = await this.call('getRecord', [institution, id], context.reference);
        return recordPlain(record);
      }),
    ]);
    const compromisedAfter =
      this.atomicGovernance && r.commitment !== ZERO && r.keyEpoch
        ? await context.read(`compromise:${institution}:${r.keyEpoch}`, async () =>
            Number(
              (
                await this.call('compromisedAfter', [institution, r.keyEpoch], context.reference)
              )[0],
            ),
          )
        : 0;
    return { institution: org, record: r, compromisedAfter, query: context.query };
  }

  async snapshot(institution, id = ZERO) {
    if (!is32(institution) || !(is32(id) || id === ZERO))
      throw new Error('机构编号或凭证编号格式有误，请复制并填写完整编号。');
    return this.withReadContext((context) => this.readAt(context, institution, id));
  }

  async institution(institution) {
    return this.withReadContext(async (context) => ({
      institution: await this.readInstitutionAt(context, institution),
      query: context.query,
    }));
  }
  async role(account) {
    const block = await this.latestBlock();
    const reference = this.blockReference(block);
    const [[governor], [institution]] = await Promise.all([
      this.call('governors', [account], reference),
      this.call('keyInstitution', [account], reference),
    ]);
    const org =
      institution === ZERO ? null : await this.call('institutions', [institution], reference);
    await this.confirmBlock(block);
    return (
      [
        governor ? '治理成员' : '',
        org?.enabled && org.key.toLowerCase() === account ? '签发方' : '',
      ]
        .filter(Boolean)
        .join(' · ') || '普通账户'
    );
  }
  async readProposal(id, account, block, threshold) {
    const reference = this.blockReference(block);
    const p = await this.call('proposals', [id], reference);
    if (p.deadline === 0n) throw new Error('提案不存在');
    const action = Number(p.action);
    const [org, voted, proposer] = await Promise.all([
      this.call('institutions', [p.institution], reference),
      account ? this.call('approved', [id, account], reference).then(([value]) => value) : null,
      this.atomicGovernance
        ? this.call('proposer', [id], reference).then(([value]) => value.toLowerCase())
        : null,
    ]);
    const stale = !(this.atomicGovernance && action >= 3) && p.revision !== org.revision;
    const deadline = Number(p.deadline);
    const pending = !stale && !p.cancelled && !p.executed && deadline > Number(block.timestamp);
    return {
      id,
      action,
      institution: p.institution,
      key: p.key.toLowerCase(),
      enabled: p.enabled,
      credentialId: p.credentialId,
      reasonHash: p.reasonHash,
      revision: Number(p.revision),
      deadline,
      blockTimestamp: Number(block.timestamp),
      approvals: Number(p.approvals),
      threshold,
      executed: p.executed,
      cancelled: p.cancelled,
      stale,
      pending,
      alreadyApproved: voted,
      proposer,
      canWithdraw: pending && account !== null && account === proposer && p.approvals === 1n,
    };
  }
  async proposal(id, account = null) {
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('提案编号无效');
    await this.getDeploymentInfo({ cache: true });
    const block = await this.latestBlock();
    const [threshold] = await this.call('threshold', [], this.blockReference(block));
    const entry = await this.readProposal(id, account, block, Number(threshold));
    await this.confirmBlock(block);
    return entry;
  }
  async recentProposals(account = null) {
    await this.getDeploymentInfo({ cache: true });
    const block = await this.latestBlock();
    const reference = this.blockReference(block);
    const [[count], [threshold]] = await Promise.all([
      this.call('proposalCount', [], reference),
      this.call('threshold', [], reference),
    ]);
    const length = Math.min(8, Number(count));
    const entries = await Promise.all(
      Array.from({ length }, (_, i) =>
        this.readProposal(Number(count) - i, account, block, Number(threshold)),
      ),
    );
    await this.confirmBlock(block);
    return entries;
  }
}
