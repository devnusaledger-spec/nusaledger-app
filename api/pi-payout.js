import * as StellarSdk from '@stellar/stellar-sdk';
import * as bip39 from 'bip39';
import { derivePath } from 'ed25519-hd-key';

// Derive Stellar/Pi Ed25519 Keypair from 24-word BIP39 Mnemonic (Pi Network path m/44'/314159'/0')
async function derivePiKeypair(mnemonic) {
  const seed = await bip39.mnemonicToSeed(mnemonic.trim().toLowerCase());
  const derived = derivePath("m/44'/314159'/0'", seed.toString('hex'));
  return StellarSdk.Keypair.fromRawEd25519Seed(derived.key);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { uid, amount, memo } = req.body;
  const PI_API_KEY = process.env.PI_API_KEY;
  const PI_WALLET_SEED = process.env.PI_WALLET_SEED;

  if (!PI_API_KEY || !PI_WALLET_SEED) {
    return res.status(500).json({ error: 'Server missing PI_API_KEY or PI_WALLET_SEED in Vercel Env' });
  }
  if (!uid || !amount || Number(amount) <= 0) {
    return res.status(400).json({ error: 'Invalid uid or withdrawal amount' });
  }

  try {
    // 1. Create A2U Payment on Pi Platform API
    const createRes = await fetch('https://api.minepi.com/v2/payments', {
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

    const paymentData = await createRes.json();
    let activePayment = null;

    if (!createRes.ok) {
      // If there is an incomplete/ongoing A2U payment, resume & complete it automatically!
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

    // 2. Sign & Submit Blockchain Transaction from App Wallet
    const appKeypair = await derivePiKeypair(PI_WALLET_SEED);
    const server = new StellarSdk.Horizon.Server(horizonUrl);
    const sourceAccount = await server.loadAccount(appKeypair.publicKey());

    const tx = new StellarSdk.TransactionBuilder(sourceAccount, {
      fee: StellarSdk.BASE_FEE,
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
      .setTimeout(60)
      .build();

    tx.sign(appKeypair);
    const submitResult = await server.submitTransaction(tx);
    const txid = submitResult.hash;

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
      message: 'Withdrawal sent directly to Pioneer Pi Wallet!'
    });
  } catch (err) {
    return res.status(500).json({ error: 'Payout execution error: ' + err.message });
  }
}
