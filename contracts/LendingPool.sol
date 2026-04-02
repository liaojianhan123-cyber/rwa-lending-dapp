// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/access/Ownable.sol";

/**
 * @title LendingPool
 * @notice Accepts RWAT as collateral, mUSDC as borrowing asset.
 *
 * Key parameters:
 *   LTV                  = 50%   (borrow up to 50% of collateral value)
 *   LIQUIDATION_THRESHOLD = 75%  (health factor < 1 triggers liquidation)
 *   LIQUIDATION_BONUS     = 5%   (liquidator receives 5% bonus on seized collateral)
 *   BORROW_APR_BPS        = 1200 (12% fixed annual borrow rate)
 *
 * Health factor = (collateralValue * LIQUIDATION_THRESHOLD) / debtValue
 * Health factor < 1e18 => position is undercollateralised and can be liquidated.
 *
 * Price: owner calls setPrice(newPrice) where price is expressed as
 *        mUSDC per 1 RWAT (scaled by 1e6, matching mUSDC decimals).
 *        e.g. setPrice(100 * 1e6) means 1 RWAT = 100 mUSDC.
 */
contract LendingPool is Ownable {
    IERC20 public immutable mUSDC;  // borrowing asset  (decimals = 6)
    IERC20 public immutable rwat;   // collateral asset (decimals = 18)

    uint256 public constant LTV_NUMERATOR           = 50;
    uint256 public constant LIQUIDATION_THRESHOLD   = 75;
    uint256 public constant LIQUIDATION_BONUS       = 5;
    uint256 public constant BORROW_APR_BPS          = 1200; // 12%
    uint256 public constant BPS_DENOMINATOR         = 10_000;
    uint256 public constant PERCENT_DENOMINATOR     = 100;
    uint256 public constant HEALTH_FACTOR_PRECISION = 1e18;
    uint256 public constant YIELD_PRECISION         = 1e18;
    uint256 public constant YEAR_IN_SECONDS         = 365 days;

    /// @notice mUSDC price of 1 RWAT, scaled to 1e6 (mUSDC decimals)
    uint256 public rwatPrice;

    /// @notice Principal mUSDC deposited by each liquidity provider
    mapping(address => uint256) public deposits;

    /// @notice RWAT collateral locked per borrower
    mapping(address => uint256) public collateral;

    /// @notice Outstanding borrower debt in mUSDC (principal + accrued interest)
    mapping(address => uint256) public debt;

    /// @notice Last timestamp at which borrower interest was accrued
    mapping(address => uint256) public lastAccruedAt;

    /// @notice Claimable mUSDC yield per liquidity provider
    mapping(address => uint256) public claimableYield;

    /// @notice Snapshot of global yield index already credited to supplier
    mapping(address => uint256) public supplierYieldIndex;

    /// @notice Total principal supplied by all LPs
    uint256 public totalDeposits;

    /// @notice Total outstanding borrower debt (principal + accrued interest)
    uint256 public totalDebtOutstanding;

    /// @notice Total mUSDC currently sitting in the pool and available for withdrawal/borrowing
    uint256 public totalLiquidity;

    /// @notice Global accumulated yield index used for proportional LP yield distribution
    uint256 public accYieldPerDeposit;

    event Deposited(address indexed user, uint256 amount);
    event Withdrawn(address indexed user, uint256 amount);
    event Borrowed(address indexed user, uint256 collateralAmount, uint256 borrowedAmount);
    event Repaid(address indexed user, uint256 repaidAmount, uint256 collateralReturned);
    event YieldClaimed(address indexed user, uint256 amount);
    event InterestAccrued(address indexed user, uint256 interestAmount);
    event Liquidated(
        address indexed liquidator,
        address indexed borrower,
        uint256 debtRepaid,
        uint256 collateralSeized
    );
    event PriceUpdated(uint256 oldPrice, uint256 newPrice);

    modifier nonZero(uint256 amount) {
        require(amount > 0, "LendingPool: amount must be > 0");
        _;
    }

    modifier validAddress(address addr) {
        require(addr != address(0), "LendingPool: zero address");
        _;
    }

    modifier priceSet() {
        require(rwatPrice > 0, "LendingPool: price not set");
        _;
    }

    constructor(
        address _mUSDC,
        address _rwat,
        address initialOwner
    ) Ownable(initialOwner) validAddress(_mUSDC) validAddress(_rwat) {
        mUSDC = IERC20(_mUSDC);
        rwat = IERC20(_rwat);
    }

    /// @notice Update the RWAT/mUSDC price (simulated oracle)
    /// @param newPrice mUSDC amount per 1 RWAT (scaled 1e6)
    function setPrice(uint256 newPrice) external onlyOwner nonZero(newPrice) {
        uint256 old = rwatPrice;
        rwatPrice = newPrice;
        emit PriceUpdated(old, newPrice);
    }

    /// @notice Deposit mUSDC into the pool to provide liquidity and earn yield
    function deposit(uint256 amount) external nonZero(amount) {
        _accrueSupplier(msg.sender);
        require(
            mUSDC.transferFrom(msg.sender, address(this), amount),
            "LendingPool: transfer failed"
        );

        deposits[msg.sender] += amount;
        totalDeposits += amount;
        totalLiquidity += amount;
        supplierYieldIndex[msg.sender] = accYieldPerDeposit;

        emit Deposited(msg.sender, amount);
    }

    /// @notice Withdraw previously deposited principal mUSDC
    function withdraw(uint256 amount) external nonZero(amount) {
        _accrueSupplier(msg.sender);
        require(deposits[msg.sender] >= amount, "LendingPool: insufficient deposit");
        require(totalLiquidity >= amount, "LendingPool: insufficient liquidity");

        deposits[msg.sender] -= amount;
        totalDeposits -= amount;
        totalLiquidity -= amount;
        supplierYieldIndex[msg.sender] = accYieldPerDeposit;

        require(mUSDC.transfer(msg.sender, amount), "LendingPool: transfer failed");
        emit Withdrawn(msg.sender, amount);
    }

    /// @notice Claim accumulated lender yield in mUSDC
    function claimYield() external {
        _accrueSupplier(msg.sender);
        uint256 amount = claimableYield[msg.sender];
        require(amount > 0, "LendingPool: no yield to claim");
        require(totalLiquidity >= amount, "LendingPool: insufficient liquidity");

        claimableYield[msg.sender] = 0;
        totalLiquidity -= amount;

        require(mUSDC.transfer(msg.sender, amount), "LendingPool: transfer failed");
        emit YieldClaimed(msg.sender, amount);
    }

    /**
     * @notice Lock RWAT as collateral and borrow mUSDC (LTV 50%).
     * @param collateralAmount RWAT to lock (18 decimals)
     * @param borrowAmount     mUSDC to borrow (6 decimals)
     */
    function borrow(uint256 collateralAmount, uint256 borrowAmount)
        external
        nonZero(collateralAmount)
        nonZero(borrowAmount)
        priceSet
    {
        _accrueBorrowerInterest(msg.sender);

        uint256 newCollateral = collateral[msg.sender] + collateralAmount;
        uint256 maxBorrowAmount = _maxBorrow(newCollateral);
        require(debt[msg.sender] + borrowAmount <= maxBorrowAmount, "LendingPool: exceeds LTV");
        require(totalLiquidity >= borrowAmount, "LendingPool: insufficient liquidity");

        require(
            rwat.transferFrom(msg.sender, address(this), collateralAmount),
            "LendingPool: collateral transfer failed"
        );

        collateral[msg.sender] = newCollateral;
        debt[msg.sender] += borrowAmount;
        totalDebtOutstanding += borrowAmount;
        totalLiquidity -= borrowAmount;
        lastAccruedAt[msg.sender] = block.timestamp;

        require(mUSDC.transfer(msg.sender, borrowAmount), "LendingPool: borrow transfer failed");
        emit Borrowed(msg.sender, collateralAmount, borrowAmount);
    }

    /**
     * @notice Repay mUSDC debt and reclaim RWAT collateral.
     *         Repaying the full debt returns all collateral.
     *         Partial repayment returns proportional collateral.
     * @param repayAmount mUSDC to repay (must be <= outstanding debt)
     */
    function repay(uint256 repayAmount) external nonZero(repayAmount) {
        _accrueBorrowerInterest(msg.sender);

        uint256 userDebt = debt[msg.sender];
        require(userDebt > 0, "LendingPool: no debt");
        require(repayAmount <= userDebt, "LendingPool: repay exceeds debt");

        uint256 collateralToReturn = (collateral[msg.sender] * repayAmount) / userDebt;

        require(
            mUSDC.transferFrom(msg.sender, address(this), repayAmount),
            "LendingPool: repay transfer failed"
        );

        debt[msg.sender] -= repayAmount;
        totalDebtOutstanding -= repayAmount;
        collateral[msg.sender] -= collateralToReturn;
        totalLiquidity += repayAmount;
        lastAccruedAt[msg.sender] = debt[msg.sender] == 0 ? 0 : block.timestamp;

        require(rwat.transfer(msg.sender, collateralToReturn), "LendingPool: collateral return failed");
        emit Repaid(msg.sender, repayAmount, collateralToReturn);
    }

    /**
     * @notice Liquidate an undercollateralised position (health factor < 1).
     *         Liquidator repays the full debt and receives the collateral
     *         plus a 5% bonus (capped at available collateral).
     * @param borrower Address of the position to liquidate
     */
    function liquidate(address borrower)
        external
        validAddress(borrower)
        priceSet
    {
        require(borrower != msg.sender, "LendingPool: cannot self-liquidate");
        _accrueBorrowerInterest(borrower);

        require(debt[borrower] > 0, "LendingPool: no debt to liquidate");
        require(
            getHealthFactor(borrower) < HEALTH_FACTOR_PRECISION,
            "LendingPool: position is healthy"
        );

        uint256 debtAmount = debt[borrower];
        uint256 collateralAmount = collateral[borrower];

        uint256 debtInRwat = _mUSDCtoRWAT(debtAmount);
        uint256 bonus = (debtInRwat * LIQUIDATION_BONUS) / PERCENT_DENOMINATOR;
        uint256 collateralToSeize = debtInRwat + bonus;
        if (collateralToSeize > collateralAmount) {
            collateralToSeize = collateralAmount;
        }

        debt[borrower] = 0;
        collateral[borrower] = 0;
        lastAccruedAt[borrower] = 0;
        totalDebtOutstanding -= debtAmount;
        totalLiquidity += debtAmount;

        require(
            mUSDC.transferFrom(msg.sender, address(this), debtAmount),
            "LendingPool: liquidation payment failed"
        );
        require(rwat.transfer(msg.sender, collateralToSeize), "LendingPool: collateral transfer failed");

        uint256 leftover = collateralAmount - collateralToSeize;
        if (leftover > 0) {
            require(rwat.transfer(borrower, leftover), "LendingPool: leftover transfer failed");
        }

        emit Liquidated(msg.sender, borrower, debtAmount, collateralToSeize);
    }

    /**
     * @notice Returns the health factor for a borrower (scaled to 1e18).
     *         health factor = (collateralValue * LIQUIDATION_THRESHOLD / 100) / debtValue
     *         < 1e18 => liquidatable.
     */
    function getHealthFactor(address user) public view priceSet returns (uint256) {
        uint256 userDebt = currentDebt(user);
        if (userDebt == 0) return type(uint256).max;

        uint256 collateralValueInMUSDC = _rwatToMUSDC(collateral[user]);
        uint256 thresholdValue = (collateralValueInMUSDC * LIQUIDATION_THRESHOLD) / PERCENT_DENOMINATOR;

        return (thresholdValue * HEALTH_FACTOR_PRECISION) / userDebt;
    }

    /// @notice Maximum mUSDC that can be borrowed for a given RWAT collateral (LTV 50%)
    function maxBorrow(uint256 collateralAmount) external view priceSet returns (uint256) {
        return _maxBorrow(collateralAmount);
    }

    /// @notice View the borrower's current debt including un-accrued interest
    function currentDebt(address user) public view returns (uint256) {
        uint256 storedDebt = debt[user];
        if (storedDebt == 0) return 0;

        uint256 lastTimestamp = lastAccruedAt[user];
        if (lastTimestamp == 0 || block.timestamp <= lastTimestamp) {
            return storedDebt;
        }

        uint256 elapsed = block.timestamp - lastTimestamp;
        uint256 pendingInterest = (storedDebt * BORROW_APR_BPS * elapsed) /
            (BPS_DENOMINATOR * YEAR_IN_SECONDS);

        return storedDebt + pendingInterest;
    }

    /// @notice Claimable supplier yield including un-snapshotted global yield
    function getClaimableYield(address user) external view returns (uint256) {
        uint256 pending = claimableYield[user];
        uint256 depositAmount = deposits[user];
        if (depositAmount == 0) return pending;

        uint256 indexDelta = accYieldPerDeposit - supplierYieldIndex[user];
        if (indexDelta == 0) return pending;

        return pending + ((depositAmount * indexDelta) / YIELD_PRECISION);
    }

    /// @notice Current fixed borrow APR in basis points
    function getBorrowAPR() external pure returns (uint256) {
        return BORROW_APR_BPS;
    }

    /// @notice Estimated supply APR derived from utilization and the fixed borrow APR
    function getSupplyAPR() external view returns (uint256) {
        if (totalDeposits == 0) return 0;

        uint256 utilizationBps = (totalDebtOutstanding * BPS_DENOMINATOR) / totalDeposits;
        if (utilizationBps > BPS_DENOMINATOR) {
            utilizationBps = BPS_DENOMINATOR;
        }

        return (BORROW_APR_BPS * utilizationBps) / BPS_DENOMINATOR;
    }

    function _accrueBorrowerInterest(address user) internal {
        uint256 storedDebt = debt[user];
        if (storedDebt == 0) {
            lastAccruedAt[user] = block.timestamp;
            return;
        }

        uint256 lastTimestamp = lastAccruedAt[user];
        if (lastTimestamp == 0) {
            lastAccruedAt[user] = block.timestamp;
            return;
        }
        if (block.timestamp <= lastTimestamp) return;

        uint256 elapsed = block.timestamp - lastTimestamp;
        uint256 interest = (storedDebt * BORROW_APR_BPS * elapsed) /
            (BPS_DENOMINATOR * YEAR_IN_SECONDS);

        if (interest > 0) {
            debt[user] += interest;
            totalDebtOutstanding += interest;
            _distributeYield(interest);
            emit InterestAccrued(user, interest);
        }

        lastAccruedAt[user] = block.timestamp;
    }

    function _accrueSupplier(address user) internal {
        uint256 depositAmount = deposits[user];
        if (depositAmount == 0) {
            supplierYieldIndex[user] = accYieldPerDeposit;
            return;
        }

        uint256 indexDelta = accYieldPerDeposit - supplierYieldIndex[user];
        if (indexDelta > 0) {
            claimableYield[user] += (depositAmount * indexDelta) / YIELD_PRECISION;
            supplierYieldIndex[user] = accYieldPerDeposit;
        }
    }

    function _distributeYield(uint256 interestAmount) internal {
        if (interestAmount == 0 || totalDeposits == 0) return;
        accYieldPerDeposit += (interestAmount * YIELD_PRECISION) / totalDeposits;
    }

    function _rwatToMUSDC(uint256 rwatAmount) internal view returns (uint256) {
        return (rwatAmount * rwatPrice) / 1e18;
    }

    function _mUSDCtoRWAT(uint256 musdcAmount) internal view returns (uint256) {
        return (musdcAmount * 1e18) / rwatPrice;
    }

    function _maxBorrow(uint256 collateralAmount) internal view returns (uint256) {
        uint256 collateralValue = _rwatToMUSDC(collateralAmount);
        return (collateralValue * LTV_NUMERATOR) / PERCENT_DENOMINATOR;
    }
}
