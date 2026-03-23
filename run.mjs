// main.mjs
import { ethers } from "ethers"
import fetch from "node-fetch"
import { config } from "dotenv"
import { readFileSync, existsSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"

config()

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

const clean = (val, fallback = "") => {
  if (!val) return fallback
  return String(val).trim()
}

const CONFIG = {
  RPC_URL: clean(process.env.RPC_URL, "https://base-sepolia-rpc.publicnode.com"),
  API_BASE: clean(process.env.API_BASE, "https://testnet.vibestarter.xyz/api"),
  PRIVATE_KEY: clean(process.env.PRIVATE_KEY),
  PRIVATE_KEYS_FILE: clean(process.env.PRIVATE_KEYS_FILE, "privatekey.txt"),
  MIN_ETHOS_SCORE: Number(clean(process.env.MIN_ETHOS_SCORE, "1200")),
  INVEST_AMOUNT: clean(process.env.INVEST_AMOUNT, "0.01"),
  AUTO_REFUND: process.env.AUTO_REFUND === "true",
  AUTO_VOTE: process.env.AUTO_VOTE === "true",
  AUTO_CLAIM: process.env.AUTO_CLAIM === "true",
  AUTO_INVEST: process.env.AUTO_INVEST === "true",
  INVEST_COUNT: Number(process.env.INVEST_COUNT) || 2,
  RANDOM_SELECTION: process.env.RANDOM_SELECTION !== "false",
  MAX_ELIGIBLE_SCAN: Number(process.env.MAX_ELIGIBLE_SCAN) || 20,
  MIN_VOTES_THRESHOLD: Number(clean(process.env.MIN_VOTES_THRESHOLD, "5")),
  SKIP_IF_TIE: process.env.SKIP_IF_TIE !== "false",
  MIN_GAS_PRICE_GWEI: Number(clean(process.env.MIN_GAS_PRICE_GWEI, "1")),
  GAS_LIMIT_CLAIM: Number(clean(process.env.GAS_LIMIT_CLAIM, "300000")),
  QUEST_TYPE: clean(process.env.QUEST_TYPE, "questClaimedTokens"),
  DRY_RUN: process.env.DRY_RUN === "true",
  MAX_RETRIES: Number(clean(process.env.MAX_RETRIES, "3")),
  RPC_TIMEOUT_MS: Number(clean(process.env.RPC_TIMEOUT_MS, "15000")),
  ACCOUNT_DELAY_MS: Number(clean(process.env.ACCOUNT_DELAY_MS, "5000")),
  LOOP_ENABLED: process.env.LOOP_ENABLED === "true",
  LOOP_INTERVAL_HOURS: Number(clean(process.env.LOOP_INTERVAL_HOURS, "24")),
  LOOP_INTERVAL_MS: Number(process.env.LOOP_INTERVAL_MS) || (Number(clean(process.env.LOOP_INTERVAL_HOURS, "24")) * 60 * 60 * 1000)
}


function loadPrivateKeys() {
  const keys = []
  if (CONFIG.PRIVATE_KEY) {
    keys.push(CONFIG.PRIVATE_KEY)
    console.log("🔑 Loaded 1 private key from .env")
    return keys
  }
  const filePath = join(__dirname, CONFIG.PRIVATE_KEYS_FILE)
  
  if (existsSync(filePath)) {
    const content = readFileSync(filePath, "utf-8")
    const lines = content.split("\n")
    
    for (const line of lines) {
      const key = clean(line)
      if (key && !key.startsWith("#") && !key.startsWith("//")) {
        keys.push(key)
      }
    }
    
    console.log(`🔑 Loaded ${keys.length} private key(s) from ${CONFIG.PRIVATE_KEYS_FILE}`)
    return keys
  }
  
  console.error("❌ No private key found in .env or privatekey.txt")
  process.exit(1)
}

const ESCROW_ABI = [
  "function contribute() payable",
  "function claimContributorRefund()" 
]

const CLAIM_ABI = [
  "function claimTokens(address token) external"
]

const sleep = (ms) => new Promise(res => setTimeout(res, ms))

const withRetry = async (fn, retries = CONFIG.MAX_RETRIES, label = "operation") => {
  for (let i = 0; i < retries; i++) {
    try {
      return await fn()
    } catch (err) {
      if (i === retries - 1) throw err
      console.warn(`⚠️ ${label} failed (attempt ${i+1}/${retries}), retrying...`)
      await sleep(1000 * (i + 1))
    }
  }
}

const formatDuration = (ms) => {
  const hours = Math.floor(ms / (1000 * 60 * 60))
  const minutes = Math.floor((ms % (1000 * 60 * 60)) / (1000 * 60))
  const seconds = Math.floor((ms % (1000 * 60)) / 1000)
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`
  if (minutes > 0) return `${minutes}m ${seconds}s`
  return `${seconds}s`
}

class API {
  constructor(base) {
    this.base = base
    this.cookies = ""
  }

  async fetch(endpoint, options = {}) {
    const url = `${this.base}${endpoint}`
    const headers = {
      accept: "*/*",
      "content-type": "application/json",
      origin: "https://testnet.vibestarter.xyz",
      referer: "https://testnet.vibestarter.xyz/account",
      "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/146.0.0.0 Safari/537.36",
      cookie: this.cookies,
      ...options.headers
    }

    console.log(`🌐 ${options.method || "GET"} ${url}`)

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), CONFIG.RPC_TIMEOUT_MS)

    try {
      const res = await fetch(url, { ...options, headers, signal: controller.signal })
      clearTimeout(timeout)

      const setCookie = res.headers.get("set-cookie")
      if (setCookie) this.cookies = setCookie

      const txt = await res.text()
      if (!res.ok) throw new Error(`API ${res.status}: ${txt.slice(0, 200)}`)

      try { return JSON.parse(txt) } catch { return txt }
    } catch (err) {
      clearTimeout(timeout)
      if (err.name === "AbortError") throw new Error(`Request timeout for ${endpoint}`)
      throw err
    }
  }

  async getNonce() {
    const data = await this.fetch("/auth/siwe/nonce")
    return data.nonce
  }

  async siweLogin(privateKey) {
    const wallet = new ethers.Wallet(privateKey)
    console.log("🔐 SIWE login:", wallet.address)

    const nonce = await this.getNonce()
    const now = new Date().toISOString()
    const expires = new Date(Date.now() + 300000).toISOString()

    const message = `testnet.vibestarter.xyz wants you to sign in with your Ethereum account:
${wallet.address}

Sign in to Vibestarter

URI: https://testnet.vibestarter.xyz
Version: 1
Chain ID: 84532
Nonce: ${nonce}
Issued At: ${now}
Expiration Time: ${expires}`

    const signature = await wallet.signMessage(message)

    await this.fetch("/auth/siwe/verify", {
      method: "POST",
      body: JSON.stringify({ message, signature })
    })

    await this.fetch("/account/sync", {
      method: "POST",
      headers: { "x-wallet-address": wallet.address },
      body: JSON.stringify({ wallet: wallet.address })
    })

    console.log("✅ Account synced\n")
    return wallet
  }

  async getAccount(wallet) {
    return this.fetch(`/account?wallet=${wallet}`)
  }

  async getPortfolioDashboard(wallet) {
    return this.fetch(`/portfolio/dashboard?wallet=${wallet}`)
  }

  async getCampaigns() {
    const data = await this.fetch("/campaigns?limit=100")
    return data.campaigns || []
  }

  async getCampaign(id) {
    const data = await this.fetch(`/campaigns/${id}?view=core`)
    return data.campaign || data
  }
}

function analyzeVotes(comments) {
  const counts = { SUPPORT: 0, OPPOSE: 0, NEUTRAL: 0 }
  for (const c of comments) {
    const stance = c.stance?.toUpperCase()
    if (c.content?.includes("[VOTE:")) {
      if (counts[stance] !== undefined) counts[stance]++
    }
  }
  const total = counts.SUPPORT + counts.OPPOSE
  const majority = counts.SUPPORT > counts.OPPOSE ? "SUPPORT" : counts.OPPOSE > counts.SUPPORT ? "OPPOSE" : null
  return { ...counts, total, majority }
}

function buildVoteMessage({ campaignId, trancheId, stance, timestamp }) {
  return `vibestarter.vote:${campaignId}:${trancheId || ""}:${stance}:${timestamp}`
}

async function signVoteMessage(wallet, message) {
  return await wallet.signMessage(message)
}

async function submitVote(api, wallet, payload) {
  const { campaignId, trancheId, systemEventId, stance } = payload
  const timestamp = Math.floor(Date.now() / 1000)
  const message = buildVoteMessage({ campaignId, trancheId, stance, timestamp })
  const signature = await signVoteMessage(wallet, message)

  const body = {
    content: `[VOTE:${stance}]`,
    stance,
    parentId: null,
    trancheId: trancheId || null,
    updateId: null,
    systemEventId,
    isPinnedResponse: false,
    isPinnedUpdate: false,
    signature,
    signatureTimestamp: timestamp
  }

  console.log(`🗳️ Submitting ${stance} vote for ${campaignId}...`)
  await api.fetch(`/campaigns/${campaignId}/discussion`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-wallet-address": wallet.address },
    body: JSON.stringify(body)
  })
  console.log(`✅ Vote ${stance} submitted`)
}

async function voteByConsensus(api, wallet, campaign) {
  if (!CONFIG.AUTO_VOTE) return

  try {
    const feed = await withRetry(() => api.fetch(`/campaigns/${campaign.id}/activity-feed?limit=50`), CONFIG.MAX_RETRIES, "fetch activity feed")

    if (!feed.activeContext?.challenge) {
      console.log(`⏭️ No active challenge for ${campaign.title}, skip voting`)
      return
    }

    const windowEnd = new Date(feed.activeContext.windowEndsAt)
    if (windowEnd < new Date()) {
      console.log(`⏭️ Challenge window expired for ${campaign.title}, skip voting`)
      return
    }

    const allComments = []
    for (const item of feed.items || []) {
      if (item.comments?.length) allComments.push(...item.comments)
    }

    const analysis = analyzeVotes(allComments)
    console.log(`📊 Vote analysis for ${campaign.title}: SUPPORT=${analysis.SUPPORT}, OPPOSE=${analysis.OPPOSE}, total=${analysis.total}`)

    if (analysis.total < CONFIG.MIN_VOTES_THRESHOLD) {
      console.log(`⏭️ Only ${analysis.total} votes (min ${CONFIG.MIN_VOTES_THRESHOLD}), staying silent`)
      return
    }

    let action = null
    if (analysis.majority === "SUPPORT" && analysis.SUPPORT > analysis.OPPOSE) action = "SUPPORT"
    else if (analysis.majority === "OPPOSE" && analysis.OPPOSE > analysis.SUPPORT) action = "OPPOSE"
    else if (CONFIG.SKIP_IF_TIE) {
      console.log(`⏭️ Votes tied (${analysis.SUPPORT}-${analysis.OPPOSE}), staying silent`)
      return
    }

    if (!action) {
      console.log(`⏭️ No clear majority, staying silent`)
      return
    }

    const targetEvent = feed.items?.find(i => i.meta?.trancheId === feed.activeContext?.challengeTrancheId)
    await submitVote(api, wallet, {
      campaignId: campaign.id,
      trancheId: feed.activeContext?.challengeTrancheId,
      systemEventId: targetEvent?.id,
      stance: action
    })

  } catch (err) {
    console.error(`❌ Voting error for ${campaign?.title || "unknown"}: ${err.message}`)
  }
}

async function checkClaimableTokens(api, wallet, dashboard) {
  const claimable = []
  
  for (const inv of dashboard.investments || []) {
    if (!inv.campaign?.token?.address) continue
    
    const campaignStatus = inv.campaign.status?.toUpperCase()
    const onChainState = inv.onChainState
    if (campaignStatus !== "FUNDED" && campaignStatus !== "COMPLETED") {
      console.log(`⏭️ Skip ${inv.campaign.title}: status=${inv.campaign.status} (not claimable yet)`)
      continue
    }

    if (onChainState !== 3) {
      console.log(`⏭️ Skip ${inv.campaign.title}: onChainState=${onChainState} (not claimable)`)
      continue
    }
    
    const hasPendingChallenge = dashboard.challenges?.some(c => 
      c.campaignId === inv.campaignId && 
      c.resolution === "PENDING" &&
      !c.resolvedAt
    )
    
    if (hasPendingChallenge) {
      console.log(`⏭️ Skip ${inv.campaign.title}: has pending challenge (claim may be blocked)`)
      continue
    }
    const hasBlockedTranche = dashboard.tranches?.some(t => 
      t.campaignId === inv.campaignId && 
      t.status === "CHALLENGED" &&
      !t.paidAt &&
      !t.resolvedAt
    )
    
    if (hasBlockedTranche) {
      console.log(`⏭️ Skip ${inv.campaign.title}: has challenged tranche (claim blocked)`)
      continue
    }
    
    const allocated = inv.aggregated?.totalTokensAllocated
    if (!allocated || BigInt(allocated) === 0n) {
      console.log(`⏭️ Skip ${inv.campaign.title}: no tokens allocated`)
      continue
    }
    if (!inv.escrowAddress || inv.escrowAddress === ethers.ZeroAddress) {
      console.error(`❌ ${inv.campaign.title}: invalid escrow address`)
      continue
    }
    
    claimable.push({
      campaignId: inv.campaignId,
      campaignTitle: inv.campaign.title,
      tokenAddress: inv.campaign.token.address,
      tokenSymbol: inv.campaign.token.symbol || "UNKNOWN",
      claimContract: inv.escrowAddress,
      tokenDecimals: inv.campaign.token.decimals || 18,
      estimatedAmount: ethers.formatUnits(allocated, inv.campaign.token.decimals || 18)
    })
  }
  
  return claimable
}

async function executeClaimOnChain(wallet, claimContract, tokenAddress) {
  const contract = new ethers.Contract(claimContract, CLAIM_ABI, wallet)
  try {
    const txRequest = await contract.claimTokens.populateTransaction(tokenAddress)
    if (!txRequest.data || txRequest.data === "0x") {
      throw new Error("Failed to encode claimTokens()")
    }
  } catch (err) {
    console.error(`❌ ABI Error: ${err.message}`)
    throw err
  }
  
  const feeData = await wallet.provider.getFeeData()
  const gasPrice = feeData.gasPrice || ethers.parseUnits(String(CONFIG.MIN_GAS_PRICE_GWEI), "gwei")

  try {
    const tx = await contract.claimTokens(tokenAddress, {
      gasLimit: CONFIG.GAS_LIMIT_CLAIM,
      gasPrice
    })
    
    console.log(`📤 Claim TX sent: ${tx.hash}`)
    const receipt = await tx.wait()
    
    if (receipt.status === 1) {
      console.log(`✅ Claim confirmed!`)
      return tx.hash
    } else {
      throw new Error("Transaction reverted")
    }
    
  } catch (err) {
    const msg = err.message?.toLowerCase() || ""
    const isAlreadyClaimed = 
      msg.includes("already claimed") || 
      msg.includes("no tokens") ||
      msg.includes("claim period") ||
      (err.code === "CALL_EXCEPTION" && err.receipt?.gasUsed < 50000)
    
    if (isAlreadyClaimed) {
      console.log(`⚠️ ${tokenAddress}: already claimed or not eligible (skipping)`)
      return null 
    }
    throw err
  }
}

async function recordQuestCompletion(api, wallet, questType, txHash) {
  console.log(`📝 Recording quest: ${questType}`)
  await api.fetch("/allowlist/record-quest", {
    method: "POST",
    headers: { "content-type": "application/json", "x-wallet-address": wallet.address },
    body: JSON.stringify({ quest: questType, txHash })
  })
  console.log(`✅ Quest "${questType}" credited`)
}

async function claimAvailableTokens(api, wallet, dashboard) {
  if (!CONFIG.AUTO_CLAIM) {
    console.log("⏭️ Auto-claim disabled")
    return
  }

  console.log("\n🔍 Checking claimable tokens...")
  const claimable = await checkClaimableTokens(api, wallet, dashboard)

  if (claimable.length === 0) {
    console.log("✨ No claimable tokens found")
    return
  }

  console.log(`🎁 Found ${claimable.length} claimable token(s):`)
  for (const c of claimable) {
    console.log(`   • ${c.campaignTitle} (${c.tokenSymbol})`)
    if (c.estimatedAmount) console.log(`     └─ Amount: ~${c.estimatedAmount}`)
  }

  for (const item of claimable) {
    try {
      console.log(`\n🪙 Claiming ${item.tokenSymbol} from ${item.campaignTitle}...`)
      if (!item.claimContract) {
        console.error(`❌ No claim contract address for ${item.tokenSymbol}`)
        continue
      }
      const txHash = await executeClaimOnChain(wallet, item.claimContract, item.tokenAddress)
      await recordQuestCompletion(api, wallet, CONFIG.QUEST_TYPE, txHash)
      await sleep(2000)
    } catch (err) {
      console.error(`❌ Claim failed for ${item.tokenSymbol}: ${err.message}`)
      if (err.message?.includes("reverted")) {
        console.error("   └─ Possible causes: already claimed, not eligible, or contract error")
      }
    }
  }
  console.log("\n✅ Claim process completed")
}
async function invest(api, wallet, campaign) {
  const amountWei = ethers.parseEther(CONFIG.INVEST_AMOUNT)
  console.log(`💰 Invest ${CONFIG.INVEST_AMOUNT} ETH → ${campaign.title}`)

  if (CONFIG.DRY_RUN) {
    console.log("DRY RUN skip tx")
    return
  }

  const escrow = new ethers.Contract(campaign.escrowAddress, ESCROW_ABI, wallet)
  const tx = await escrow.contribute({ value: amountWei, gasLimit: 300000 })
  console.log("TX:", tx.hash)
  await tx.wait()

  await api.fetch(`/campaigns/${campaign.id}/contribute`, {
    method: "POST",
    headers: { "x-wallet-address": wallet.address },
    body: JSON.stringify({ wallet: wallet.address, amount: amountWei.toString(), txHash: tx.hash })
  })
  console.log("✅ Contribution recorded")
}

async function tryRefund(api, wallet, investment) {
  if (!CONFIG.AUTO_REFUND) return

  if (investment.campaign?.status !== "FAILED") return
  
  if (investment.refundClaimed === true) {
    console.log(`✅ Refund already claimed for ${investment.campaign.title}`)
    return
  }
  
  if (investment.onChainState !== 4 && investment.onChainState !== 2) {
    console.log(`⏭️ ${investment.campaign.title}: onChainState=${investment.onChainState}, not refundable yet`)
    return
  }
  
  console.log(`🔄 Refund available: ${investment.campaign.title}`)
  
  if (CONFIG.DRY_RUN) {
    console.log("DRY RUN refund")
    return
  }

  const escrowAddress = investment.escrowAddress
  if (!escrowAddress || escrowAddress === ethers.ZeroAddress) {
    console.error(`❌ Invalid escrow address for ${investment.campaign.title}`)
    return
  }

  const escrow = new ethers.Contract(escrowAddress, ESCROW_ABI, wallet)
  
  try {
    const txRequest = await escrow.claimContributorRefund.populateTransaction()
    
    if (!txRequest.data || txRequest.data === "0x") {
      console.error("❌ Failed to encode claimContributorRefund()")
      return
    }
    console.log(`📡 Encoded: ${txRequest.data}`)
    
    const tx = await escrow.claimContributorRefund({ 
      gasLimit: 300000 
    })
    
    console.log(`🔄 Refund TX: ${tx.hash}`)
    const receipt = await tx.wait()
    
    if (receipt.status === 1) {
      console.log(`✅ Refund successful! ETH received`)
    } else {
      console.error(`❌ Refund reverted on-chain`)
    }

  } catch (err) {
    console.error(`❌ Refund failed: ${err.message}`)
    if (err.reason) console.error("Reason:", err.reason)
    if (err.data) console.error("Raw error data:", err.data)
  }
}

async function scanCampaigns(api, wallet, dashboard) {
  if (!CONFIG.AUTO_INVEST) {
    console.log("⏭️ AUTO_INVEST disabled")
    return
  }

  const backedCampaignIds = new Set(
    (dashboard.investments || [])
      .map(inv => inv.campaignId?.toLowerCase())
      .filter(id => id)
  )
  
  console.log(`📋 Already backed (${backedCampaignIds.size}):`, Array.from(backedCampaignIds))
  console.log(`🎯 Target: Invest in ${CONFIG.INVEST_COUNT} new campaign(s)`)

  const allCampaigns = await api.getCampaigns()
  const eligibleCampaigns = []

  for (const c of allCampaigns) {
    if (eligibleCampaigns.length >= CONFIG.MAX_ELIGIBLE_SCAN) break
    if (c.status !== "ACTIVE") continue
    
    const cId = String(c.id).toLowerCase()
    if (backedCampaignIds.has(cId)) {
      console.log(`⏭️ Skip ${c.title} (Already backed - from dashboard)`)
      continue
    }

    let campaign
    try {
      campaign = await api.getCampaign(c.id)
    } catch { continue }

    const ethos = campaign.founder?.ethosCache?.score || 0
    if (ethos < CONFIG.MIN_ETHOS_SCORE) continue

    eligibleCampaigns.push({ campaign, ethos })
  }

  console.log(`✨ Found ${eligibleCampaigns.length} eligible campaign(s)`)

  if (eligibleCampaigns.length === 0) {
    console.log("⚠️ No eligible campaigns to invest in")
    return
  }

  let selectedCampaigns = eligibleCampaigns
  if (CONFIG.RANDOM_SELECTION && eligibleCampaigns.length > CONFIG.INVEST_COUNT) {
    selectedCampaigns = [...eligibleCampaigns].sort(() => Math.random() - 0.5)
    console.log(`🎲 Randomly selected ${CONFIG.INVEST_COUNT} from pool`)
  }

  selectedCampaigns = selectedCampaigns.slice(0, CONFIG.INVEST_COUNT)

  let investedCount = 0
  for (const { campaign, ethos } of selectedCampaigns) {
    if (investedCount >= CONFIG.INVEST_COUNT) break

    console.log(`\n🎯 Candidate #${investedCount + 1}: ${campaign.title} (Ethos: ${ethos})`)

    if (CONFIG.AUTO_VOTE) {
      await voteByConsensus(api, wallet, campaign)
    }
    try {
      await invest(api, wallet, campaign)
      investedCount++
      if (investedCount < CONFIG.INVEST_COUNT) {
        console.log("⏳ Waiting 3 seconds before next...")
        await sleep(3000)
      }
    } catch (err) {
      console.error(`❌ Invest failed for ${campaign.title}: ${err.message}`)
    }
  }

  console.log(`\n✅ Finished: Invested in ${investedCount}/${CONFIG.INVEST_COUNT} campaign(s)`)
}

async function processAccount(privateKey) {
  try {
    const api = new API(CONFIG.API_BASE)
    const provider = new ethers.JsonRpcProvider(CONFIG.RPC_URL)
    const wallet = new ethers.Wallet(privateKey, provider)
    
    const address = wallet.address.toLowerCase()
    console.log(`\n🔄 Processing account: ${address}`)
    console.log("─".repeat(60))

    await api.siweLogin(privateKey)

    const balance = await provider.getBalance(address)
    console.log("💰 Balance:", ethers.formatEther(balance), "ETH\n")

    const dashboard = await api.getPortfolioDashboard(address)
    console.log(`👤 Dashboard loaded: ${dashboard.investments?.length || 0} investments`)

    await claimAvailableTokens(api, wallet, dashboard)
    if (CONFIG.AUTO_REFUND && dashboard.investments) {
      console.log(`\n🔍 Checking ${dashboard.investments.length} investments for refund...`)
      for (const investment of dashboard.investments) {
        await tryRefund(api, wallet, investment)
        await sleep(1000)
      }
    }
    await scanCampaigns(api, wallet, dashboard)

    console.log(`\n✅ Account ${address.slice(0, 10)}... completed`)
    return true
    
  } catch (err) {
    console.error(`❌ Error processing account: ${err.message}`)
    return false
  }
}

async function runCycle() {
  console.log("🚀 Vibestarter Bot - Multi-Account Edition\n")

  const privateKeys = loadPrivateKeys()
  console.log(`📦 Total accounts to process: ${privateKeys.length}\n`)

  let successCount = 0
  for (let i = 0; i < privateKeys.length; i++) {
    const pk = privateKeys[i]
    console.log(`\n🔢 [${i + 1}/${privateKeys.length}] Starting account...`)
    
    const result = await processAccount(pk)
    if (result) successCount++
    
    if (i < privateKeys.length - 1) {
      console.log(`\n⏳ Waiting ${CONFIG.ACCOUNT_DELAY_MS/1000}s before next account...`)
      await sleep(CONFIG.ACCOUNT_DELAY_MS)
    }
  }
  
  console.log("\n" + "═".repeat(60))
  console.log(`✨ Cycle completed: ${successCount}/${privateKeys.length} accounts successful`)
  console.log("═".repeat(60))
  
  return { successCount, total: privateKeys.length }
}

async function main() {
  let runCount = 0
  let isShuttingDown = false
  const shutdown = async () => {
    if (isShuttingDown) return
    isShuttingDown = true
    console.log("\n🛑 Shutdown signal received, exiting gracefully...")
    process.exit(0)
  }
  
  process.on("SIGINT", shutdown) 
  process.on("SIGTERM", shutdown) 
  
  while (!isShuttingDown) {
    runCount++
    console.log(`\n🔄 [Run #${runCount}] Starting at ${new Date().toISOString()}`)
    console.log("═".repeat(60))
    
    try {
      await runCycle()
    } catch (err) {
      console.error(`❌ Cycle #${runCount} failed: ${err.message}`)
    }
    if (!CONFIG.LOOP_ENABLED) {
      console.log("\n✅ LOOP_ENABLED=false, exiting after 1 cycle")
      break
    }
    
    const nextRun = new Date(Date.now() + CONFIG.LOOP_INTERVAL_MS)
    console.log(`\n💤 Next run scheduled: ${nextRun.toLocaleString()} (${formatDuration(CONFIG.LOOP_INTERVAL_MS)})`)
    console.log("─".repeat(60))
    
    let remaining = CONFIG.LOOP_INTERVAL_MS
    const updateInterval = 5 * 60 * 1000
    while (remaining > 0 && !isShuttingDown) {
      const waitTime = Math.min(remaining, updateInterval)
      await sleep(waitTime)
      remaining -= waitTime
      if (remaining > 0 && !isShuttingDown) {
        const hrs = Math.floor(remaining / (1000 * 60 * 60))
        const mins = Math.floor((remaining % (1000 * 60 * 60)) / (1000 * 60))
        console.log(`⏰ Still waiting: ${hrs}h ${mins}m remaining...`)
      }
    }
  }
  
  console.log("\n👋 Bot stopped. Goodbye!")
}


process.on("unhandledRejection", (r) => console.error("Unhandled:", r))
process.on("uncaughtException", (e) => { console.error("Fatal:", e); process.exit(1) })

main().catch(console.error)
