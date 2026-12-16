import * as StellarSdk from '@stellar/stellar-sdk';
import * as bip39 from 'bip39';
import { derivePath } from 'ed25519-hd-key';

// Scan standard Pi Network & Stellar HD derivation indices to locate active App Wallet (GCGJD...YLZP2)
async function resolveActiveAppKeypair(seedInput, server) {
  const clean = seedInput.trim();
  const candidates = [];

  if (clean.startsWith('S') && clean.length === 56) {
    candidates.push(StellarSdk.Keypair.fromSecret(clean));
  } else {
    const seed = await bip39.mnemonicToSeed(clean.toLowerCase());
    const hex = seed.toString('hex');

    const paths = [
      "m/44'/314159'/0'",
      "m/44'/314159'/0'/0'",
      "m/44'/314159'/0'/0'/0'",
      "m/44'/314159'/1'",
      "m/44'/314159'/2'",
      "m/44'/314159'/3'",
      "m/44'/148'/0'"
    ];

    for (const path of paths) {
      const derived = derivePath(path, hex);
      candidates.push(StellarSdk.Keypair.fromRawEd25519Seed(derived.key));
    }
  }

  for (const kp of candidates) {
    try {
      const acc = await server.loadAccount(kp.publicKey());
      return { keypair: kp, account: acc };
    } catch (e) {
      // Try next derivation index
    }
  }

  throw new Error('Could not find active App Wallet on Pi Horizon from PI_WALLET_SEED.');
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { uid, amount, memo } = req.body;
  const PI_API_KEY = process.env.PI_API_KEY || process.env.PI_NETWORK_API_KEY;
  const PI_WALLET_SEED = process.env.PI_WALLET_SEED;

  if (!PI_API_KEY || !PI_WALLET_SEED) {
    return res.status(500).json({ error: 'Server missing PI_API_KEY or PI_WALLET_SEED in Vercel Env' });
  }
  if (!uid || !amount || Number(amount) <= 0) {
    return res.status(400).json({ error: 'Invalid uid or withdrawal amount' });
  }

  try {
    // 1. Create or Resume A2U Payment on Pi Platform API
    let createRes = await fetch('https://api.minepi.com/v2/payments', {
      method: 'POST',
      headers: {
        Authorization: `Key ${PI_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        payment: {
          amount: Number(Number(amount).toFixed(6)),
          memo: memo || 'NusaLedger Merchant Sub-Wallet Withdrawal',
          metadata: { type: 'MERCHANT_WITHDRAWAL', uid },
          uid
        }
      })
    });

    let paymentData = await createRes.json();
    let activePayment = null;

    if (!createRes.ok) {
      if (paymentData.error === 'ongoing_payment_found' && paymentData.payment) {
        activePayment = paymentData.payment;
      } else {
        return res.status(createRes.status).json({
          error: `Pi API (${createRes.status}): ${JSON.stringify(paymentData)}`,
          details: paymentData
        });
      }
    } else {
      activePayment = paymentData;
    }

    const paymentId = activePayment.identifier;
    const recipientAddress = activePayment.to_address;
    const payoutAmount = Number(activePayment.amount || amount).toFixed(7);
    const networkPassphrase = activePayment.network || 'Pi Testnet';
    const horizonUrl =
      networkPassphrase === 'Pi Network'
        ? 'https://api.mainnet.minepi.com'
        : 'https://api.testnet.minepi.com';

    // 2. Resolve Active App Wallet (GCGJD...YLZP2) & Sign Transaction
    const server = new StellarSdk.Horizon.Server(horizonUrl);
    const { keypair: appKeypair, account: sourceAccount } = await resolveActiveAppKeypair(
      PI_WALLET_SEED,
      server
    );

    // Prevent self-transfer error if App Wallet == Recipient Wallet
    if (appKeypair.publicKey() === recipientAddress) {
      await fetch(`https://api.minepi.com/v2/payments/${paymentId}/cancel`, {
        method: 'POST',
        headers: { Authorization: `Key ${PI_API_KEY}` }
      }).catch(() => {});
      return res.status(400).json({
        error: `App Wallet (${appKeypair.publicKey().slice(0, 8)}...) is identical to your personal recipient wallet. In Pi Network, App Wallet and Pioneer Recipient Wallet must be two different addresses.`
      });
    }

    const baseFee = await server.fetchBaseFee();
    const tx = new StellarSdk.TransactionBuilder(sourceAccount, {
      fee: Math.max(Number(baseFee), 100000).toString(),
      networkPassphrase
    })
      .addMemo(StellarSdk.Memo.text(paymentId))
      .addOperation(
        StellarSdk.Operation.payment({
          destination: recipientAddress,
          asset: StellarSdk.Asset.native(),
          amount: payoutAmount
        })
      )
      .setTimeout(180)
      .build();

    tx.sign(appKeypair);

    let txid = '';
    try {
      const submitResult = await server.submitTransaction(tx);
      txid = submitResult.hash;
    } catch (horizonErr) {
      const resultCodes = horizonErr?.response?.data?.extras?.result_codes || horizonErr.message;
      // Cancel stuck payment so user is not blocked on next attempt
      await fetch(`https://api.minepi.com/v2/payments/${paymentId}/cancel`, {
        method: 'POST',
        headers: { Authorization: `Key ${PI_API_KEY}` }
      }).catch(() => {});
      return res.status(400).json({
        error: `Horizon (${networkPassphrase}) rejected tx: ${JSON.stringify(resultCodes)} | From: ${appKeypair.publicKey().slice(0, 8)}... -> To: ${recipientAddress.slice(0, 8)}...`
      });
    }

    // 3. Complete A2U Payment on Pi Platform API
    const completeRes = await fetch(`https://api.minepi.com/v2/payments/${paymentId}/complete`, {
      method: 'POST',
      headers: {
        Authorization: `Key ${PI_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ txid })
    });

    const completeData = await completeRes.json();
    if (!completeRes.ok) {
      return res.status(completeRes.status).json({ error: 'A2U Complete failed', details: completeData });
    }

    return res.status(200).json({
      success: true,
      paymentId,
      txid,
      fromWallet: appKeypair.publicKey(),
      toWallet: recipientAddress,
      message: 'Withdrawal sent directly to Pioneer Pi Wallet!'
    });
  } catch (err) {
    return res.status(500).json({ error: 'Payout execution error: ' + err.message });
  }
}
