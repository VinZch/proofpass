// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;
/// Registry for issuer-scoped credential commitments.
contract ProofPassRegistry {
    error NotAdmin();
    error NotActiveIssuer();
    error InvalidExpiry();
    error DuplicateCredential(bytes32 id);
    address public admin;
    address public pendingAdmin;
    uint64 public constant MAX_VALIDITY = 10 * 365 days;
    mapping(address => bool) public issuers;
    struct Record {
        bytes32 commitment;
        uint64 registeredAt;
        uint64 validUntil;
        bool revoked;
    }
    mapping(address => mapping(bytes32 => Record)) private records;
    mapping(address => mapping(bytes32 => uint64)) public revokedAt;
    event IssuerSet(address indexed issuer, bool enabled);
    event Issued(address indexed issuer, bytes32 indexed id, bytes32 commitment, uint64 validUntil);
    event Revoked(address indexed issuer, bytes32 indexed id);
    event AdminTransferStarted(address indexed current, address indexed pending);
    event AdminTransferCancelled(address indexed current, address indexed pending);
    event AdminChanged(address indexed previous, address indexed next);
    constructor() {
        admin = msg.sender;
        emit AdminChanged(address(0), msg.sender);
    }
    function transferAdmin(address next) external {
        require(msg.sender == admin && next != address(0) && next != admin, 'admin/transfer');
        pendingAdmin = next;
        emit AdminTransferStarted(admin, next);
    }
    function acceptAdmin() external {
        require(msg.sender == pendingAdmin, 'admin/pending');
        emit AdminChanged(admin, msg.sender);
        admin = msg.sender;
        pendingAdmin = address(0);
    }
    function cancelAdminTransfer() external {
        require(msg.sender == admin && pendingAdmin != address(0), 'admin/transfer');
        emit AdminTransferCancelled(admin, pendingAdmin);
        pendingAdmin = address(0);
    }
    function setIssuer(address issuer, bool enabled) external {
        if (msg.sender != admin) revert NotAdmin();
        require(issuer != address(0), 'issuer/zero');
        issuers[issuer] = enabled;
        emit IssuerSet(issuer, enabled);
    }
    function issue(bytes32 id, bytes32 commitment, uint64 validUntil) external {
        if (!issuers[msg.sender]) revert NotActiveIssuer();
        require(id != 0 && commitment != 0, 'empty');
        if (validUntil <= block.timestamp || validUntil > block.timestamp + MAX_VALIDITY)
            revert InvalidExpiry();
        if (records[msg.sender][id].commitment != 0) revert DuplicateCredential(id);
        records[msg.sender][id] = Record(commitment, uint64(block.timestamp), validUntil, false);
        emit Issued(msg.sender, id, commitment, validUntil);
    }
    function revoke(bytes32 id) external {
        if (!issuers[msg.sender]) revert NotActiveIssuer();
        _revoke(msg.sender, id);
    }

    /// Revoke a specific credential when its signing address has been suspended.
    function revokeSuspended(address issuer, bytes32 id) external {
        if (msg.sender != admin) revert NotAdmin();
        require(!issuers[issuer], 'issuer is active');
        _revoke(issuer, id);
    }

    function _revoke(address issuer, bytes32 id) private {
        Record storage record = records[issuer][id];
        require(record.commitment != 0 && !record.revoked, 'record');
        record.revoked = true;
        revokedAt[issuer][id] = uint64(block.timestamp);
        emit Revoked(issuer, id);
    }
    function getRecord(address issuer, bytes32 id) external view returns (Record memory) {
        return records[issuer][id];
    }
}
