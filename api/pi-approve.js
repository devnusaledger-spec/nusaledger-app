export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { paymentId } = req.body || {};
  const API_KEY = process.env.PI_NETWORK_API_KEY || process.env.PI_API_KEY;

  if (!API_KEY) {
    return res.status(500).json({ error: 'Server missing PI_NETWORK_API_KEY in Vercel Environment Variables' });
  }
  if (!paymentId || typeof paymentId !== 'string') {
    return res.status(400).json({ error: 'Invalid paymentId' });
  }

  try {
    // 1. Retrieve & validate authoritative payment state from Pi Platform API
    const getRes = await fetch(`https://api.minepi.com/v2/payments/${encodeURIComponent(paymentId)}`, {
      method: 'GET',
      headers: { Authorization: `Key ${API_KEY}` }
    });
    const paymentInfo = await getRes.json();

   if (!getRes.ok) {
      return res.status(getRes.status).json({
        error: `Pi API (${getRes.status}): ${paymentInfo.message || paymentInfo.error || JSON.stringify(paymentInfo)}`,
        details: paymentInfo
      });
    }

    // Validate direction (must be user_to_app) & amount > 0
    if (paymentInfo.direction !== 'user_to_app' || Number(paymentInfo.amount) <= 0) {
      return res.status(400).json({ error: 'Invalid payment direction or amount' });
    }

    // Idempotency check: if already approved, return 200 immediately
    if (paymentInfo.status && paymentInfo.status.developer_approved) {
      return res.status(200).json({ approved: true, idempotent: true, payment: paymentInfo });
    }

    // 2. Approve payment on Pi Platform API
    const approveRes = await fetch(`https://api.minepi.com/v2/payments/${encodeURIComponent(paymentId)}/approve`, {
      method: 'POST',
      headers: {
        Authorization: `Key ${API_KEY}`,
        'Content-Type': 'application/json'
      }
    });

    const approveData = await approveRes.json();
    if (!approveRes.ok) {
      return res.status(approveRes.status).json({
        error: approveData.message || 'Pi server approval failed',
        details: approveData
      });
    }

    return res.status(200).json({ approved: true, payment: approveData });
  } catch (err) {
    return res.status(500).json({ error: 'Approval execution error: ' + err.message });
  }
}
