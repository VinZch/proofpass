// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

/// Separate registry: does not migrate or mutate the existing base registry.
/// Unreleased revision with proposer-only withdrawal and two-person execution.
contract ProofPassGoverned {
    error NotGovernor();
    error NotActiveIssuer();
    error InvalidExpiry();
    error DuplicateCredential(bytes32 id);
    error InvalidWithdrawal();

    struct Institution {
        address key;
        uint64 epoch;
        uint64 revision;
        bool enabled;
    }
    struct Record {
        bytes32 commitment;
        uint64 registeredAt;
        uint64 validUntil;
        address issuedBy;
        uint64 keyEpoch;
        bytes32 previousId;
        bytes32 replacedBy;
        uint64 revokedAt;
        uint8 revocationKind;
        bytes32 reasonHash;
    }
    enum Action {
        Register,
        Rotate,
        SetEnabled,
        EmergencyRevoke,
        CompromiseEpoch
    }
    struct Proposal {
        Action action;
        bytes32 institution;
        address key;
        bool enabled;
        bytes32 credentialId;
        bytes32 reasonHash;
        uint64 revision;
        uint64 deadline;
        uint8 approvals;
        bool executed;
        bool cancelled;
    }
    uint64 public constant MAX_VALIDITY = 10 * 365 days;
    mapping(address => bool) public governors;
    address[] public governorList;
    uint8 public constant threshold = 2;
    mapping(bytes32 => Institution) public institutions;
    // A retired key cannot be re-used, including by another institution.
    mapping(address => bytes32) public keyInstitution;
    mapping(bytes32 => mapping(bytes32 => Record)) private records;
    uint256 public proposalCount;
    mapping(uint256 => Proposal) public proposals;
    mapping(uint256 => mapping(address => bool)) public approved;
    mapping(uint256 => address) public proposer;
    mapping(bytes32 => mapping(uint64 => uint64)) public compromisedAfter;

    event Proposed(
        uint256 indexed proposalId,
        bytes32 indexed institution,
        Action action,
        address proposer
    );
    event Approved(uint256 indexed proposalId, address indexed governor);
    event Executed(uint256 indexed proposalId);
    event Cancelled(uint256 indexed proposalId);
    event InstitutionChanged(bytes32 indexed institution, address key, uint64 epoch, bool enabled);
    event Issued(
        bytes32 indexed institution,
        bytes32 indexed id,
        address indexed issuer,
        bytes32 commitment
    );
    event IssuedDetails(
        bytes32 indexed institution,
        bytes32 indexed id,
        uint64 validUntil,
        uint64 keyEpoch
    );
    event EpochCompromised(bytes32 indexed institution, uint64 indexed epoch, uint64 since);
    event Revoked(bytes32 indexed institution, bytes32 indexed id, uint8 kind, bytes32 reasonHash);
    event Corrected(bytes32 indexed institution, bytes32 indexed oldId, bytes32 indexed newId);

    modifier onlyGovernor() {
        if (!governors[msg.sender]) revert NotGovernor();
        _;
    }
    modifier onlyIssuer(bytes32 institution) {
        Institution storage org = institutions[institution];
        if (!org.enabled || org.key != msg.sender) revert NotActiveIssuer();
        _;
    }
    constructor(address[] memory owners, uint8 required) {
        require(owners.length == 3 && required == 2, 'threshold');
        for (uint256 i; i < owners.length; ++i) {
            require(owners[i] != address(0) && !governors[owners[i]], 'owner');
            governors[owners[i]] = true;
            governorList.push(owners[i]);
        }
    }
    function propose(
        Action action,
        bytes32 institution,
        address key,
        bool enabled,
        bytes32 credentialId,
        bytes32 reasonHash,
        uint64 deadline
    ) external onlyGovernor returns (uint256 id) {
        require(institution != 0 && reasonHash != 0, 'empty');
        require(deadline > block.timestamp && deadline <= block.timestamp + 7 days, 'deadline');
        Institution storage org = institutions[institution];
        require(
            action == Action.Register ? org.key == address(0) : org.key != address(0),
            'institution'
        );
        // Canonical action fields avoid misleading unused parameters in proposals.
        if (action == Action.Register || action == Action.Rotate) {
            // Governance members must not double as institution signing keys.
            require(
                key != address(0) &&
                    keyInstitution[key] == 0 &&
                    !governors[key] &&
                    !enabled &&
                    credentialId == 0,
                'key/fields'
            );
        } else if (action == Action.SetEnabled) {
            require(key == address(0) && credentialId == 0, 'fields');
            require(org.enabled != enabled, 'unchanged');
        } else if (action == Action.EmergencyRevoke) {
            require(key == address(0) && !enabled && credentialId != 0, 'fields');
            Record storage target = records[institution][credentialId];
            require(target.commitment != 0 && target.revocationKind == 0, 'credential');
        } else {
            // For this action alone, the proposal target encodes (epoch << 64) | since.
            uint256 target = uint256(credentialId);
            uint64 epoch = uint64(target >> 64);
            uint64 since = uint64(target);
            uint64 previous = compromisedAfter[institution][epoch];
            require(key == address(0) && !enabled && target >> 128 == 0, 'fields');
            require(
                epoch > 0 && epoch <= org.epoch && since > 0 && since <= block.timestamp,
                'epoch/time'
            );
            require(previous == 0 || since < previous, 'unchanged');
        }
        id = ++proposalCount;
        proposals[id] = Proposal(
            action,
            institution,
            key,
            enabled,
            credentialId,
            reasonHash,
            org.revision,
            deadline,
            1,
            false,
            false
        );
        proposer[id] = msg.sender;
        approved[id][msg.sender] = true;
        emit Proposed(id, institution, action, msg.sender);
        emit Approved(id, msg.sender);
    }
    function _pending(uint256 id) private view {
        Proposal storage p = proposals[id];
        require(
            id != 0 &&
                id <= proposalCount &&
                !p.executed &&
                !p.cancelled &&
                p.deadline > block.timestamp,
            'not pending'
        );
        if (p.action != Action.EmergencyRevoke && p.action != Action.CompromiseEpoch) {
            require(p.revision == institutions[p.institution].revision, 'stale proposal');
        }
    }
    function _approve(uint256 id) private {
        _pending(id);
        require(!approved[id][msg.sender], 'already approved');
        approved[id][msg.sender] = true;
        ++proposals[id].approvals;
        emit Approved(id, msg.sender);
    }

    function approve(uint256 id) external onlyGovernor {
        _approve(id);
    }

    function approveAndExecute(uint256 id) external onlyGovernor {
        _approve(id);
        if (proposals[id].approvals >= threshold) _execute(id);
    }

    function cancel(uint256 id) external onlyGovernor {
        _pending(id);
        Proposal storage p = proposals[id];
        if (msg.sender != proposer[id] || p.approvals != 1) revert InvalidWithdrawal();
        p.cancelled = true;
        emit Cancelled(id);
    }

    function execute(uint256 id) external onlyGovernor {
        _pending(id);
        _execute(id);
    }

    function _execute(uint256 id) private {
        Proposal storage p = proposals[id];
        require(p.approvals >= threshold, 'threshold');
        p.executed = true;
        Institution storage org = institutions[p.institution];
        if (p.action == Action.Register || p.action == Action.Rotate) {
            require(p.key != address(0) && keyInstitution[p.key] == 0, 'used key');
            keyInstitution[p.key] = p.institution;
            org.key = p.key;
            ++org.epoch;
            // Rotation never silently re-enables a suspended institution.
            if (p.action == Action.Register) org.enabled = true;
        } else if (p.action == Action.SetEnabled) {
            org.enabled = p.enabled;
        } else if (p.action == Action.EmergencyRevoke) {
            _revoke(p.institution, p.credentialId, 3, p.reasonHash);
        } else {
            uint64 epoch = uint64(uint256(p.credentialId) >> 64);
            uint64 since = uint64(uint256(p.credentialId));
            uint64 previous = compromisedAfter[p.institution][epoch];
            require(previous == 0 || since < previous, 'unchanged');
            compromisedAfter[p.institution][epoch] = since;
            emit EpochCompromised(p.institution, epoch, since);
        }
        if (p.action <= Action.SetEnabled) {
            ++org.revision;
            emit InstitutionChanged(p.institution, org.key, org.epoch, org.enabled);
        }
        emit Executed(id);
    }
    function _issue(
        bytes32 institution,
        bytes32 id,
        bytes32 commitment,
        uint64 validUntil,
        bytes32 previousId
    ) private {
        require(id != 0 && commitment != 0, 'empty');
        if (validUntil <= block.timestamp || validUntil > block.timestamp + MAX_VALIDITY)
            revert InvalidExpiry();
        if (records[institution][id].commitment != 0) revert DuplicateCredential(id);
        Record storage r = records[institution][id];
        r.commitment = commitment;
        r.registeredAt = uint64(block.timestamp);
        r.validUntil = validUntil;
        r.issuedBy = msg.sender;
        r.keyEpoch = institutions[institution].epoch;
        r.previousId = previousId;
        emit Issued(institution, id, msg.sender, commitment);
        emit IssuedDetails(institution, id, validUntil, r.keyEpoch);
    }
    function issue(
        bytes32 institution,
        bytes32 id,
        bytes32 commitment,
        uint64 validUntil
    ) external onlyIssuer(institution) {
        _issue(institution, id, commitment, validUntil, 0);
    }
    function _revoke(bytes32 institution, bytes32 id, uint8 kind, bytes32 reasonHash) private {
        Record storage r = records[institution][id];
        require(r.commitment != 0 && r.revocationKind == 0 && reasonHash != 0, 'record/reason');
        r.revokedAt = uint64(block.timestamp);
        r.revocationKind = kind;
        r.reasonHash = reasonHash;
        emit Revoked(institution, id, kind, reasonHash);
    }
    function revoke(
        bytes32 institution,
        bytes32 id,
        bytes32 reasonHash
    ) external onlyIssuer(institution) {
        _revoke(institution, id, 1, reasonHash);
    }
    function correct(
        bytes32 institution,
        bytes32 oldId,
        bytes32 newId,
        bytes32 commitment,
        uint64 validUntil,
        bytes32 reasonHash
    ) external onlyIssuer(institution) {
        _revoke(institution, oldId, 2, reasonHash);
        _issue(institution, newId, commitment, validUntil, oldId);
        records[institution][oldId].replacedBy = newId;
        emit Corrected(institution, oldId, newId);
    }
    function getRecord(bytes32 institution, bytes32 id) external view returns (Record memory) {
        return records[institution][id];
    }
}
