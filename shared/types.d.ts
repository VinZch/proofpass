export interface RegistryConfig {
  chainId: number;
  registryAddress: string;
  mode?: string;
  policyVersion?: string;
}

export interface CredentialPayload {
  schemaVersion: number;
  chainId: number;
  registryAddress: string;
  issuer: string;
  credentialId: string;
  title: string;
  holderRef: string;
  validUntil: number;
}

export interface BasePayload extends CredentialPayload {
  category: string;
  level: string;
}

interface GovernedFields extends CredentialPayload {
  institution: string;
  keyEpoch: number;
  previousId: string;
}

export type GovernedPayload = GovernedFields &
  ({ schemaVersion: 3; holderAddress?: never } | { schemaVersion: 4; holderAddress: string });

export interface CredentialPackage<P extends CredentialPayload = CredentialPayload> {
  payload: P;
  salt: string;
  receipt?: TransactionResult;
}

export interface TransactionResult {
  state?: string;
  transactionHash?: string;
  confirmed?: boolean;
  receiptStatus?: string;
  outerTo?: string;
  wrapped?: boolean;
}

export interface Query {
  blockNumber: number;
  blockHash: string;
  blockTimestamp?: number;
  at: string;
  chainId: number;
  registryAddress: string;
}

export interface Record {
  commitment: string;
  registeredAt: number;
  validUntil: number;
  issuedBy: string;
  keyEpoch: number;
  previousId: string;
  replacedBy: string;
  revokedAt: number;
  revocationKind: number;
  reasonHash: string;
}

export interface Snapshot {
  record: Record;
  institution: { key: string; epoch: number; enabled: boolean };
  query: Query & { blockTimestamp: number };
  compromisedAfter?: number;
}

export interface WalletProvider {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
  on?(event: string, callback: (...args: unknown[]) => void): void;
}

declare global {
  interface Window {
    ethereum?: WalletProvider;
  }
}

export type VerificationFacts = {
  content: 'match' | 'mismatch' | 'unavailable';
  record: 'absent' | 'active' | 'replaced' | 'revoked' | 'emergency_revoked' | 'unknown';
  institution: 'enabled' | 'disabled' | 'unknown';
  key: 'current' | 'rotated' | 'compromised' | 'not_applicable' | 'unknown';
  expiry: 'valid' | 'expired' | 'unknown';
  holderBinding: 'unbound' | 'wallet';
};

export interface Decision {
  verdict: 'pass' | 'warning' | 'fail';
  reasonCodes: string[];
  technicalPass: boolean;
  canPresent: boolean;
  conclusion: string;
}

export interface VerificationReport extends Decision {
  reportVersion: 2;
  facts: VerificationFacts;
  query: Query & { blockTimestamp: number };
}

export type VerificationOutcome =
  | { kind: 'invalid_input'; code: string }
  | { kind: 'unavailable'; code: string; retryable: boolean }
  | { kind: 'evaluated'; report: VerificationReport };

export interface ReadContext {
  reference: { blockHash: string; requireCanonical: true };
  query: Query & { blockTimestamp: number };
  signal?: AbortSignal;
  read<T>(key: string, operation: () => Promise<T>): Promise<T>;
}
