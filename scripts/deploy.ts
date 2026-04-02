import { network } from "hardhat";

const { ethers } = await network.connect();

const [deployer] = await ethers.getSigners();
console.log("Deploying with account:", deployer.address);

// 1. Deploy MockUSDC
const MockUSDC = await ethers.getContractFactory("MockUSDC");
const mockUSDC = await MockUSDC.deploy();
await mockUSDC.waitForDeployment();
console.log("MockUSDC deployed to:", await mockUSDC.getAddress());

// 2. Deploy RWAToken
const RWAToken = await ethers.getContractFactory("RWAToken");
const rwaToken = await RWAToken.deploy(deployer.address);
await rwaToken.waitForDeployment();
console.log("RWAToken deployed to:", await rwaToken.getAddress());

// 3. Deploy LendingPool
const LendingPool = await ethers.getContractFactory("LendingPool");
const lendingPool = await LendingPool.deploy(
  await mockUSDC.getAddress(),
  await rwaToken.getAddress(),
  deployer.address
);
await lendingPool.waitForDeployment();
console.log("LendingPool deployed to:", await lendingPool.getAddress());

// 4. Set initial oracle price: 1 RWAT = 100 mUSDC
const initialPrice = ethers.parseUnits("100", 6);
const setPriceTx = await lendingPool.setPrice(initialPrice);
await setPriceTx.wait();
console.log("Initial RWAT price set to:", ethers.formatUnits(initialPrice, 6), "mUSDC");

// 5. Mint 1000 RWAT to deployer
const mintAmount = ethers.parseUnits("1000", 18);
const tx = await rwaToken.mint(deployer.address, mintAmount);
await tx.wait();
console.log(`Minted 1000 RWAT to deployer (${deployer.address})`);
