import { expect } from "chai";
import { MaxUint256 } from "ethers";
import { network } from "hardhat";

const { ethers } = await network.connect();

const ONE_E18 = 10n ** 18n;
const ONE_YEAR = 365 * 24 * 60 * 60;
const parseRWAT = (n: number) => BigInt(n) * ONE_E18;
const parseMUSDC = (n: number) => BigInt(n) * 10n ** 6n;

describe("LendingPool", function () {
  let owner: Awaited<ReturnType<typeof ethers.getSigner>>;
  let userA: Awaited<ReturnType<typeof ethers.getSigner>>;
  let userB: Awaited<ReturnType<typeof ethers.getSigner>>;
  let userC: Awaited<ReturnType<typeof ethers.getSigner>>;

  let mockUSDC: Awaited<ReturnType<typeof ethers.deployContract>>;
  let rwaToken: Awaited<ReturnType<typeof ethers.deployContract>>;
  let lendingPool: Awaited<ReturnType<typeof ethers.deployContract>>;

  const INITIAL_PRICE = parseMUSDC(100);

  before(async function () {
    [owner, userA, userB, userC] = await ethers.getSigners();

    mockUSDC = await ethers.deployContract("MockUSDC");
    rwaToken = await ethers.deployContract("RWAToken", [owner.address]);
    lendingPool = await ethers.deployContract("LendingPool", [
      await mockUSDC.getAddress(),
      await rwaToken.getAddress(),
      owner.address,
    ]);

    await lendingPool.connect(owner).setPrice(INITIAL_PRICE);
  });

  it("Test 1: userA calls faucet and deposits 5000 mUSDC", async function () {
    await mockUSDC.connect(userA).faucet();
    expect(await mockUSDC.balanceOf(userA.address)).to.equal(parseMUSDC(10_000));

    const depositAmount = parseMUSDC(5_000);
    await mockUSDC.connect(userA).approve(await lendingPool.getAddress(), depositAmount);
    await lendingPool.connect(userA).deposit(depositAmount);

    expect(await lendingPool.deposits(userA.address)).to.equal(depositAmount);
    expect(await lendingPool.totalLiquidity()).to.equal(depositAmount);
    expect(await lendingPool.totalDeposits()).to.equal(depositAmount);
    expect(await mockUSDC.balanceOf(userA.address)).to.equal(parseMUSDC(5_000));
  });

  it("Test 2: owner mints 100 RWAT to userB; userB borrows 4000 mUSDC (50% LTV)", async function () {
    const rwatAmount = parseRWAT(100);
    const borrowAmount = parseMUSDC(4_000);

    await rwaToken.connect(owner).mint(userB.address, rwatAmount);
    expect(await rwaToken.balanceOf(userB.address)).to.equal(rwatAmount);

    await rwaToken.connect(userB).approve(await lendingPool.getAddress(), rwatAmount);
    await lendingPool.connect(userB).borrow(rwatAmount, borrowAmount);

    expect(await lendingPool.collateral(userB.address)).to.equal(rwatAmount);
    expect(await lendingPool.debt(userB.address)).to.equal(borrowAmount);
    expect(await mockUSDC.balanceOf(userB.address)).to.equal(borrowAmount);
    expect(await lendingPool.totalLiquidity()).to.equal(parseMUSDC(1_000));
    expect(await lendingPool.totalDebtOutstanding()).to.equal(borrowAmount);

    const hf = await lendingPool.getHealthFactor(userB.address);
    expect(hf > ONE_E18).to.be.true;
  });

  it("Test 3: interest accrues over time and LP can claim lender yield", async function () {
    await ethers.provider.send("evm_increaseTime", [ONE_YEAR]);
    await ethers.provider.send("evm_mine", []);

    const currentDebt = await lendingPool.currentDebt(userB.address);
    expect(currentDebt).to.equal(parseMUSDC(4_480));

    const claimableBeforeRepay = await lendingPool.getClaimableYield(userA.address);
    expect(claimableBeforeRepay).to.equal(0n);

    await mockUSDC.connect(userB).faucet();
    await mockUSDC.connect(userB).approve(await lendingPool.getAddress(), currentDebt);
    await lendingPool.connect(userB).repay(currentDebt);

    const residualDebt = await lendingPool.currentDebt(userB.address);
    if (residualDebt > 0n) {
      await mockUSDC.connect(userB).approve(await lendingPool.getAddress(), residualDebt);
      await lendingPool.connect(userB).repay(residualDebt);
    }

    const totalRepaid = currentDebt + residualDebt;

    expect(await lendingPool.debt(userB.address)).to.equal(0n);
    expect(await lendingPool.collateral(userB.address)).to.equal(0n);
    expect(await lendingPool.totalDebtOutstanding()).to.equal(0n);

    const lenderYield = await lendingPool.getClaimableYield(userA.address);
    expect(lenderYield).to.equal(totalRepaid - parseMUSDC(4_000));

    const balanceBeforeClaim = await mockUSDC.balanceOf(userA.address);
    await lendingPool.connect(userA).claimYield();
    const balanceAfterClaim = await mockUSDC.balanceOf(userA.address);

    expect(balanceAfterClaim - balanceBeforeClaim).to.equal(totalRepaid - parseMUSDC(4_000));
    expect(await lendingPool.getClaimableYield(userA.address)).to.equal(0n);
    expect(await rwaToken.balanceOf(userB.address)).to.equal(parseRWAT(100));
  });

  it("Test 4: price drop makes health factor < 1; userC liquidates userB", async function () {
    const rwatAmount = parseRWAT(100);
    const borrowAmount = parseMUSDC(4_000);

    await rwaToken.connect(userB).approve(await lendingPool.getAddress(), rwatAmount);
    await lendingPool.connect(userB).borrow(rwatAmount, borrowAmount);

    const LOW_PRICE = parseMUSDC(40);
    await lendingPool.connect(owner).setPrice(LOW_PRICE);

    const hf = await lendingPool.getHealthFactor(userB.address);
    expect(hf < ONE_E18).to.be.true;

    await mockUSDC.connect(userC).faucet();
    await mockUSDC.connect(userC).approve(await lendingPool.getAddress(), MaxUint256);

    const rwatBeforeLiquidation = await rwaToken.balanceOf(userC.address);

    await expect(lendingPool.connect(userC).liquidate(userB.address))
      .to.emit(lendingPool, "Liquidated");

    expect(await lendingPool.debt(userB.address)).to.equal(0n);
    expect(await lendingPool.collateral(userB.address)).to.equal(0n);

    const rwatAfterLiquidation = await rwaToken.balanceOf(userC.address);
    expect(rwatAfterLiquidation > rwatBeforeLiquidation).to.be.true;
    expect(rwatAfterLiquidation).to.equal(parseRWAT(100));
  });
});
