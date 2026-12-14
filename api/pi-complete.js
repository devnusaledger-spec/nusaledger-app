export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { paymentId, txid } = req.body || {};
  const API_KEY = process.env.PI_NETWORK_API_KEY || process.env.PI_API_KEY;

  if (!API_KEY) {
    return res.status(500).json({ error: 'Server missing PI_NETWORK_API_KEY in Vercel Environment Variables' });
  }
  if (!paymentId || !txid) {
    return res.status(400).json({ error: 'Missing paymentId or txid' });
  }

  try {
    // 1. Retrieve & verify payment state before completion (idempotency & safety)
    const getRes = await fetch(`https://api.minepi.com/v2/payments/${encodeURIComponent(paymentId)}`, {
      method: 'GET',
      headers: { Authorization: `Key ${API_KEY}` }
    });
    const paymentInfo = await getRes.json();

    if (!getRes.ok) {
      return res.status(getRes.status).json({
        error: paymentInfo.message || 'Failed to verify payment state',
        details: paymentInfo
      });
    }

    // Idempotency check: if already completed/verified, return 200 immediately
    if (paymentInfo.status && paymentInfo.status.developer_completed) {
      return res.status(200).json({ completed: true, idempotent: true, payment: paymentInfo });
    }

    // 2. Complete payment on Pi Platform API
    const completeRes = await fetch(`https://api.minepi.com/v2/payments/${encodeURIComponent(paymentId)}/complete`, {
      method: 'POST',
      headers: {
        Authorization: `Key ${API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ txid })
    });

    const completeData = await completeRes.json();
    if (!completeRes.ok) {
      return res.status(completeRes.status).json({
        error: completeData.message || 'Pi server completion failed',
        details: completeData
      });
    }

    return res.status(200).json({ completed: true, payment: completeData });
  } catch (err) {
    return res.status(500).json({ error: 'Completion execution error: ' + err.message });
  }
}
