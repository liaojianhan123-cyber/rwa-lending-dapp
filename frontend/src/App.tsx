import { useState, useEffect, useCallback } from "react";
import {
  BrowserProvider,
  Contract,
  MaxUint256,
  formatUnits,
  parseUnits,
  type Eip1193Provider,
} from "ethers";
import { ADDRESSES } from "./config";
import MockUSDCABI from "./abis/MockUSDC.json";
import RWATokenABI from "./abis/RWAToken.json";
import LendingPoolABI from "./abis/LendingPool.json";
import "./App.css";

interface Position {
  deposit: string;
  collateral: string;
  debt: string;
  healthFactor: string;
}

interface MarketStats {
  poolLiquidity: string;
  claimableYield: string;
  borrowAPR: string;
  supplyAPR: string;
}

const fmt6 = (value: bigint) => formatUnits(value, 6);
const fmt18 = (value: bigint) => formatUnits(value, 18);
const fmtHF = (value: bigint) =>
  value === MaxUint256 ? "--" : Number(formatUnits(value, 18)).toFixed(4);
const fmtBps = (value: bigint) => (Number(value) / 100).toFixed(2);
const shortAddr = (address: string) => `${address.slice(0, 6)}...${address.slice(-4)}`;
const DUST_THRESHOLD_6 = 100n;
const DUST_THRESHOLD_18 = 100000000000000n;

function formatDisplayAmount(value: bigint, decimals: number) {
  const threshold = decimals === 6 ? DUST_THRESHOLD_6 : DUST_THRESHOLD_18;
  if (value === 0n) return "0";
  if (value < threshold) return "< 0.0001";

  const formatted = Number(formatUnits(value, decimals));
  return formatted.toFixed(2);
}

function getReadableError(error: unknown) {
  const rawMessage =
    (error as { reason?: string; shortMessage?: string; message?: string })?.reason ??
    (error as { shortMessage?: string; message?: string })?.shortMessage ??
    (error as { message?: string })?.message ??
    String(error);

  if (rawMessage.includes("price not set")) {
    return "RWAT price is not initialized on-chain yet. Redeploy the contracts or have the owner call setPrice().";
  }

  if (rawMessage.includes("exceeds LTV")) {
    return "Borrow amount is above the current LTV limit for the collateral you entered.";
  }

  if (rawMessage.includes("insufficient liquidity")) {
    return "The pool does not have enough mUSDC liquidity for this action.";
  }

  if (rawMessage.includes("collateral transfer failed")) {
    return "RWAT collateral transfer failed. Make sure you hold enough RWAT and approved the pool.";
  }

  if (rawMessage.includes("no yield to claim")) {
    return "There is no claimable yield available yet.";
  }

  if (rawMessage.includes("CALL_EXCEPTION") || rawMessage.includes("missing revert data")) {
    return "The transaction was rejected by the contract. Check price setup, balances, and current protocol limits.";
  }

  return rawMessage;
}

export default function App() {
  const [account, setAccount] = useState("");
  const [musdcBal, setMusdcBal] = useState("--");
  const [rwatBal, setRwatBal] = useState("--");
  const [position, setPosition] = useState<Position | null>(null);
  const [marketStats, setMarketStats] = useState<MarketStats>({
    poolLiquidity: "--",
    claimableYield: "--",
    borrowAPR: "--",
    supplyAPR: "--",
  });
  const [depositAmt, setDepositAmt] = useState("");
  const [borrowCol, setBorrowCol] = useState("");
  const [borrowAmt, setBorrowAmt] = useState("");
  const [repayAmt, setRepayAmt] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  async function connectWallet() {
    if (!window.ethereum) {
      alert("MetaMask not detected");
      return;
    }

    const provider = new BrowserProvider(window.ethereum as Eip1193Provider);
    const [address] = await provider.send("eth_requestAccounts", []);
    setAccount(address);
  }

  async function contracts() {
    const provider = new BrowserProvider(window.ethereum as Eip1193Provider);
    const signer = await provider.getSigner();

    return {
      musdcR: new Contract(ADDRESSES.mockUSDC, MockUSDCABI.abi, provider),
      rwatR: new Contract(ADDRESSES.rwaToken, RWATokenABI.abi, provider),
      poolR: new Contract(ADDRESSES.lendingPool, LendingPoolABI.abi, provider),
      musdcW: new Contract(ADDRESSES.mockUSDC, MockUSDCABI.abi, signer),
      rwatW: new Contract(ADDRESSES.rwaToken, RWATokenABI.abi, signer),
      poolW: new Contract(ADDRESSES.lendingPool, LendingPoolABI.abi, signer),
    };
  }

  const refresh = useCallback(async () => {
    if (!account) return;

    try {
      const { musdcR, rwatR, poolR } = await contracts();
      const [mu, rw, dep, col, dbt, liquidity, claimable, borrowApr, supplyApr] = await Promise.all([
        musdcR.balanceOf(account),
        rwatR.balanceOf(account),
        poolR.deposits(account),
        poolR.collateral(account),
        poolR.currentDebt(account),
        poolR.totalLiquidity(),
        poolR.getClaimableYield(account),
        poolR.getBorrowAPR(),
        poolR.getSupplyAPR(),
      ]);

      setMusdcBal(formatDisplayAmount(mu, 6));
      setRwatBal(formatDisplayAmount(rw, 18));

      let hf = "--";
      try {
        hf = fmtHF(await poolR.getHealthFactor(account));
      } catch {
        hf = "--";
      }

      setPosition({
        deposit: formatDisplayAmount(dep, 6),
        collateral: formatDisplayAmount(col, 18),
        debt: formatDisplayAmount(dbt, 6),
        healthFactor: hf,
      });

      setMarketStats({
        poolLiquidity: formatDisplayAmount(liquidity, 6),
        claimableYield: formatDisplayAmount(claimable, 6),
        borrowAPR: fmtBps(borrowApr),
        supplyAPR: fmtBps(supplyApr),
      });
    } catch (error) {
      console.error(error);
    }
  }, [account]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  async function run(label: string, fn: () => Promise<void>) {
    setBusy(true);
    setStatus(`${label} pending...`);

    try {
      await fn();
      setStatus(`OK: ${label} succeeded`);
      await refresh();
    } catch (error: unknown) {
      setStatus(`ERROR: ${label} failed: ${getReadableError(error)}`);
    } finally {
      setBusy(false);
    }
  }

  const handleFaucet = () =>
    run("Faucet", async () => {
      const { musdcW } = await contracts();
      await (await musdcW.faucet()).wait();
    });

  const handleDeposit = () =>
    run("Deposit", async () => {
      const { musdcW, poolW } = await contracts();
      const amount = parseUnits(depositAmt, 6);
      await (await musdcW.approve(ADDRESSES.lendingPool, amount)).wait();
      await (await poolW.deposit(amount)).wait();
      setDepositAmt("");
    });

  const handleBorrow = () =>
    run("Borrow", async () => {
      const { rwatR, rwatW, poolR, poolW } = await contracts();
      const collateralAmount = parseUnits(borrowCol, 18);
      const borrowAmount = parseUnits(borrowAmt, 6);

      const [price, balance] = await Promise.all([
        poolR.rwatPrice(),
        rwatR.balanceOf(account),
      ]);

      if (price === 0n) {
        throw new Error("RWAT price is not initialized on-chain yet. Redeploy the contracts or have the owner call setPrice().");
      }

      if (balance < collateralAmount) {
        throw new Error(
          `Insufficient RWAT balance. You have ${fmt18(balance)} RWAT but tried to lock ${borrowCol} RWAT.`,
        );
      }

      const currentDebt = await poolR.currentDebt(account);
      const maxBorrow = await poolR.maxBorrow(collateralAmount + (await poolR.collateral(account)));
      if (currentDebt + borrowAmount > maxBorrow) {
        throw new Error(
          `Borrow amount exceeds limit. Max total borrow for this collateral is ${fmt6(maxBorrow)} mUSDC at current price.`,
        );
      }

      await (await rwatW.approve(ADDRESSES.lendingPool, collateralAmount)).wait();
      await (await poolW.borrow(collateralAmount, borrowAmount)).wait();
      setBorrowCol("");
      setBorrowAmt("");
    });

  const handleRepay = () =>
    run("Repay", async () => {
      const { musdcW, poolW } = await contracts();
      const amount = parseUnits(repayAmt, 6);
      await (await musdcW.approve(ADDRESSES.lendingPool, amount)).wait();
      await (await poolW.repay(amount)).wait();
      setRepayAmt("");
    });

  const handleClaimYield = () =>
    run("Claim Yield", async () => {
      const { poolW } = await contracts();
      await (await poolW.claimYield()).wait();
    });

  const hfClass = (healthFactor: string) => {
    if (healthFactor === "--") return "hf-safe";

    const value = parseFloat(healthFactor);
    if (value >= 1.5) return "hf-safe";
    if (value >= 1.0) return "hf-warn";
    return "hf-danger";
  };

  return (
    <div className="app-shell">
      <div className="orb orb-left" />
      <div className="orb orb-right" />

      <div className="app">
        <header className="header">
          <div className="brand">
            <div className="brand-mark" />
            <div>
              <p className="eyebrow">Tokenized Credit Desk</p>
              <h1 className="logo">RWA Lending</h1>
            </div>
          </div>

          {account ? (
            <div className="account-wrap">
              <span className="network-pill">Localnet</span>
              <div className="account-badge">{shortAddr(account)}</div>
            </div>
          ) : (
            <button className="btn btn-primary" onClick={connectWallet}>
              Connect MetaMask
            </button>
          )}
        </header>

        <main className="layout">
          <section className="hero glass">
            <div className="hero-copy">
              <p className="eyebrow">RWA Credit Primitive</p>
              <h2 className="hero-title">Borrow stablecoins against tokenized real-world assets.</h2>
              <p className="hero-text">
                This dashboard simulates an on-chain lending market where RWAT is posted as
                collateral and mUSDC is borrowed against it.
              </p>

              {!account ? (
                <div className="hero-actions">
                  <button className="btn btn-primary" onClick={connectWallet}>
                    Launch App
                  </button>
                  <p className="hero-note">Connect your wallet to unlock balances, borrowing, yield, and repayment.</p>
                </div>
              ) : (
                <div className="hero-meta">
                  <div className="metric-chip">
                    <span>Collateral Asset</span>
                    <strong>RWAT</strong>
                  </div>
                  <div className="metric-chip">
                    <span>Borrow APR</span>
                    <strong>{marketStats.borrowAPR}%</strong>
                  </div>
                  <div className="metric-chip">
                    <span>Supply APR</span>
                    <strong>{marketStats.supplyAPR}%</strong>
                  </div>
                </div>
              )}
            </div>

            <div className="hero-panel">
              <div className="hero-stat">
                <span>mUSDC Wallet</span>
                <strong>{musdcBal}</strong>
              </div>
              <div className="hero-stat">
                <span>Pool Liquidity</span>
                <strong>{marketStats.poolLiquidity}</strong>
              </div>
              <div className="hero-stat">
                <span>RWAT Wallet</span>
                <strong>{rwatBal}</strong>
              </div>
              <div className="hero-stat">
                <span>Claimable Yield</span>
                <strong>{marketStats.claimableYield}</strong>
              </div>
              <div className="hero-stat">
                <span>Health Factor</span>
                <strong className={position ? hfClass(position.healthFactor) : "hf-safe"}>
                  {position?.healthFactor ?? "--"}
                </strong>
              </div>
            </div>
          </section>

          {account ? (
            <>
              <section className="stats-grid">
                <article className="stat-card glass">
                  <span className="stat-label">Deposited</span>
                  <strong className="stat-value">{position?.deposit ?? "--"}</strong>
                  <span className="stat-unit">mUSDC supplied as liquidity</span>
                </article>

                <article className="stat-card glass">
                  <span className="stat-label">Collateral Locked</span>
                  <strong className="stat-value">{position?.collateral ?? "--"}</strong>
                  <span className="stat-unit">RWAT backing your loans</span>
                </article>

                <article className="stat-card glass">
                  <span className="stat-label">Outstanding Debt</span>
                  <strong className="stat-value">{position?.debt ?? "--"}</strong>
                  <span className="stat-unit">mUSDC currently borrowed with accrued interest</span>
                </article>
              </section>

              <section className="actions-grid">
                <article className="action-card glass accent-card">
                  <div className="card-head">
                    <p className="card-kicker">Liquidity</p>
                    <h3>Faucet</h3>
                  </div>
                  <p className="hint">Mint 10,000 mUSDC instantly for local testing and pool funding.</p>
                  <button className="btn btn-primary full" onClick={handleFaucet} disabled={busy}>
                    Get 10,000 mUSDC
                  </button>
                </article>

                <article className="action-card glass">
                  <div className="card-head">
                    <p className="card-kicker">Supply</p>
                    <h3>Deposit mUSDC</h3>
                  </div>
                  <p className="hint">Supply mUSDC to the pool and earn yield sourced from borrower interest payments.</p>
                  <div className="input-stack">
                    <input
                      type="number"
                      min="0"
                      placeholder="Amount (mUSDC)"
                      value={depositAmt}
                      onChange={(event) => setDepositAmt(event.target.value)}
                    />
                    <button className="btn btn-secondary" onClick={handleDeposit} disabled={busy || !depositAmt}>
                      Deposit
                    </button>
                  </div>
                  <div className="mini-metrics">
                    <div>
                      <span>Supply APR</span>
                      <strong>{marketStats.supplyAPR}%</strong>
                    </div>
                    <div>
                      <span>Claimable Yield</span>
                      <strong>{marketStats.claimableYield} mUSDC</strong>
                    </div>
                  </div>
                </article>

                <article className="action-card glass">
                  <div className="card-head">
                    <p className="card-kicker">Borrow</p>
                    <h3>Borrow mUSDC</h3>
                  </div>
                  <p className="hint">Lock RWAT as collateral. Interest accrues over time at a fixed annual borrow APR.</p>
                  <div className="input-grid">
                    <input
                      type="number"
                      min="0"
                      placeholder="RWAT collateral"
                      value={borrowCol}
                      onChange={(event) => setBorrowCol(event.target.value)}
                    />
                    <input
                      type="number"
                      min="0"
                      placeholder="mUSDC to borrow"
                      value={borrowAmt}
                      onChange={(event) => setBorrowAmt(event.target.value)}
                    />
                  </div>
                  <button className="btn btn-secondary full" onClick={handleBorrow} disabled={busy || !borrowCol || !borrowAmt}>
                    Approve &amp; Borrow
                  </button>
                  <div className="mini-metrics">
                    <div>
                      <span>Borrow APR</span>
                      <strong>{marketStats.borrowAPR}%</strong>
                    </div>
                    <div>
                      <span>Pool Liquidity</span>
                      <strong>{marketStats.poolLiquidity} mUSDC</strong>
                    </div>
                  </div>
                </article>

                <article className="action-card glass">
                  <div className="card-head">
                    <p className="card-kicker">Yield</p>
                    <h3>Claim Yield</h3>
                  </div>
                  <p className="hint">Realize the lender yield you have earned from borrower interest accrual.</p>
                  <button className="btn btn-secondary full" onClick={handleClaimYield} disabled={busy}>
                    Claim mUSDC Yield
                  </button>
                  <div className="mini-metrics">
                    <div>
                      <span>Claimable</span>
                      <strong>{marketStats.claimableYield} mUSDC</strong>
                    </div>
                  </div>
                </article>

                <article className="action-card glass">
                  <div className="card-head">
                    <p className="card-kicker">Repay</p>
                    <h3>Repay mUSDC</h3>
                  </div>
                  <p className="hint">Reduce debt and unlock a proportional amount of RWAT collateral.</p>
                  <div className="input-stack">
                    <input
                      type="number"
                      min="0"
                      placeholder="Amount (mUSDC)"
                      value={repayAmt}
                      onChange={(event) => setRepayAmt(event.target.value)}
                    />
                    <button className="btn btn-secondary" onClick={handleRepay} disabled={busy || !repayAmt}>
                      Approve &amp; Repay
                    </button>
                  </div>
                </article>
              </section>

              {position && (
                <section className="position-panel glass">
                  <div className="panel-head">
                    <div>
                      <p className="eyebrow">Risk Overview</p>
                      <h3>Your Position</h3>
                    </div>
                    <div className={`health-badge ${hfClass(position.healthFactor)}`}>
                      HF {position.healthFactor}
                    </div>
                  </div>

                  <div className="position-list">
                    <div className="position-row">
                      <span>Deposited Liquidity</span>
                      <strong>{position.deposit} mUSDC</strong>
                    </div>
                    <div className="position-row">
                      <span>Collateral Posted</span>
                      <strong>{position.collateral} RWAT</strong>
                    </div>
                    <div className="position-row">
                      <span>Borrowed Amount</span>
                      <strong>{position.debt} mUSDC</strong>
                    </div>
                    <div className="position-row">
                      <span>Claimable Yield</span>
                      <strong>{marketStats.claimableYield} mUSDC</strong>
                    </div>
                    <div className="position-row">
                      <span>Health Factor</span>
                      <strong className={hfClass(position.healthFactor)}>{position.healthFactor}</strong>
                    </div>
                  </div>
                </section>
              )}

              {status && (
                <div className={`status glass ${status.startsWith("OK:") ? "status-ok" : "status-err"}`}>
                  {status}
                </div>
              )}
            </>
          ) : (
            <section className="empty-state glass">
              <p className="eyebrow">Wallet Required</p>
              <h3>Connect MetaMask to interact with the market.</h3>
              <p className="hint">
                Once connected, you will be able to mint test liquidity, deposit funds, earn
                lender yield, open a collateralized loan, and repay debt from the same dashboard.
              </p>
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
