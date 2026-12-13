export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { uid, amount, memo } = req.body;
  const PI_API_KEY = process.env.PI_API_KEY;
  const PI_WALLET_SEED = process.env.PI_WALLET_SEED;

  if (!PI_API_KEY || !PI_WALLET_SEED) {
    return res.status(500).json({ error: 'Server missing PI_API_KEY or PI_WALLET_SEED' });
  }
  if (!uid || !amount || Number(amount) <= 0) {
    return res.status(400).json({ error: 'Invalid uid or withdrawal amount' });
  }

  try {
    // 1. Create App-to-User (A2U) payment on Pi Platform API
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
    if (!createRes.ok) {
      return res.status(createRes.status).json({ error: 'A2U Create failed', details: paymentData });
    }

    return res.status(200).json({
      success: true,
      paymentId: paymentData.identifier,
      message: 'Withdrawal payment initialized on Pi Network'
    });
  } catch (err) {
    return res.status(500).json({ error: 'Payout server error', details: err.message });
  }
}
