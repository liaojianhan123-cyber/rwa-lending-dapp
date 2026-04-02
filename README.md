# RWA Lending DApp

An Ethereum-based decentralized lending prototype for tokenized real-world assets (RWA).

This project demonstrates a simplified on-chain credit market where:

- liquidity providers deposit `mUSDC` into a lending pool
- borrowers lock `RWAT` as collateral
- borrowers can borrow `mUSDC` against collateral
- interest accrues over time at a fixed borrow APR
- lender yield is distributed from borrower interest
- unhealthy positions can be liquidated when the health factor falls below the threshold

## Project Goal

The purpose of this project is to explore how blockchain can be used to build a transparent and programmable lending system for tokenized real-world assets.

Compared with traditional lending systems, this DApp uses smart contracts to automate:

- liquidity supply
- collateralized borrowing
- repayment
- interest accrual
- lender yield claiming
- liquidation logic

## Tech Stack

- `Solidity` for smart contracts
- `Hardhat` for compilation, testing, and deployment
- `ethers.js` for contract interaction
- `React + Vite` for the frontend
- `MetaMask` for wallet connection

## Smart Contracts

The main contracts are located in [contracts](/D:/rwa-lending-dapp/contracts):

- [MockUSDC.sol](/D:/rwa-lending-dapp/contracts/MockUSDC.sol)
  Test stablecoin used as the lending and borrowing asset

- [RWAToken.sol](/D:/rwa-lending-dapp/contracts/RWAToken.sol)
  Tokenized real-world asset used as collateral

- [LendingPool.sol](/D:/rwa-lending-dapp/contracts/LendingPool.sol)
  Core lending logic including deposit, borrow, repay, claim yield, price setting, and liquidation

## Core Features

- Fixed borrow APR: `12%`
- Supply APR derived from pool utilization
- Loan-to-value limit: `50%`
- Liquidation threshold: `75%`
- Liquidation bonus: `5%`
- Claimable lender yield distribution
- Health factor monitoring

## Project Structure

```text
rwa-lending-dapp/
├── contracts/        Solidity smart contracts
├── scripts/          Deployment scripts
├── test/             Hardhat test files
├── frontend/         React frontend application
├── hardhat.config.ts Hardhat configuration
└── README.md
```

## How to Run Locally

### 1. Install dependencies

In the project root:

```bash
npm install
```

In the frontend folder:

```bash
cd frontend
npm install
cd ..
```

### 2. Start a local Hardhat node

```bash
npx hardhat node
```

### 3. Deploy the contracts

In a new terminal:

```bash
npx hardhat run scripts/deploy.ts --network localhost
```

This deployment script:

- deploys `MockUSDC`
- deploys `RWAToken`
- deploys `LendingPool`
- sets the initial RWAT price
- mints RWAT to the deployer account

### 4. Update frontend contract addresses

After deployment, copy the deployed addresses into:

- [frontend/src/config.ts](/D:/rwa-lending-dapp/frontend/src/config.ts)

Make sure the frontend ABI files match the latest compiled contracts:

- [frontend/src/abis/LendingPool.json](/D:/rwa-lending-dapp/frontend/src/abis/LendingPool.json)
- [frontend/src/abis/MockUSDC.json](/D:/rwa-lending-dapp/frontend/src/abis/MockUSDC.json)
- [frontend/src/abis/RWAToken.json](/D:/rwa-lending-dapp/frontend/src/abis/RWAToken.json)

### 5. Start the frontend

```bash
cd frontend
npm run dev
```

Then connect MetaMask to the local Hardhat network and interact with the app.

## Demo Flow

A simple demo flow for this project is:

1. Connect MetaMask
2. Claim test `mUSDC` using the faucet
3. Deposit `mUSDC` into the pool
4. Borrow `mUSDC` using `RWAT` as collateral
5. Observe debt, APR, and health factor
6. Repay the loan
7. Claim lender yield

## Testing

Run the test suite with:

```bash
npx hardhat test
```

The tests cover:

- liquidity deposit
- borrowing under LTV rules
- interest accrual
- lender yield claiming
- liquidation after price drop

## Current Limitations

This is still a prototype and has several limitations:

- price is manually set by the contract owner
- interest model is simplified
- no decentralized oracle integration yet
- no multi-asset lending support
- not production-audited

## Future Improvements

- integrate a decentralized oracle such as Chainlink
- implement a dynamic utilization-based interest model
- improve lender share accounting
- support multiple collateral assets
- enhance frontend analytics and risk dashboards

## Academic Context

This project was developed as part of a blockchain development assignment focused on:

- blockchain fundamentals
- Ethereum smart contracts
- Web3 frontend interaction
- decentralized application architecture

## License

This repository is for educational use.
